/**
 * A pool of stdio language servers, one per language, started on first use
 * and kept warm for the session.
 *
 * Documents are synced from disk before every question: a file the server has
 * not seen is opened, one whose content differs from what the server holds is
 * sent again in full. A server that crashes is started again once on the next
 * question; a second crash makes its language unavailable for the session.
 * Every server runs in its own process group so that `dispose` can take its
 * children with it.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { CodeDiagnostic, CodeLocation, CodePosition, SemanticProvider } from "../code/semantic.js";
import { JsonRpcConnection, RpcTimeoutError, abortError } from "./jsonrpc.js";
import { columnToUtf16, confine, fromUri, looksInside, preview, realRoot, splitLines, toRelative, toUri, utf16ToColumn } from "./paths.js";

export interface LspServerSpec {
  /** Shared by servers for the same files; the first one installed is used. */
  language: string;
  /** File extensions, lower case with the dot. */
  extensions: ReadonlyArray<string>;
  /**
   * A binary name looked up on `PATH` (and, for a trusted project, first in
   * its `node_modules/.bin`); or an absolute path.
   */
  command: string;
  args?: ReadonlyArray<string>;
  /** The LSP language id by extension. Default: the language. */
  languageIds?: Readonly<Record<string, string>>;
  initializationOptions?: unknown;
  /** Answers to `workspace/configuration`, by section; null when absent. */
  settings?: Readonly<Record<string, unknown>>;
  /** Extra environment for the process. */
  env?: Readonly<Record<string, string>>;
}

const TS_IDS = { ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "typescriptreact", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascriptreact" };

/** The servers Lether knows, in order of preference within a language. */
export const KNOWN_SERVERS: ReadonlyArray<LspServerSpec> = [
  { language: "typescript", extensions: Object.keys(TS_IDS), command: "typescript-language-server", args: ["--stdio"], languageIds: TS_IDS },
  { language: "python", extensions: [".py", ".pyi"], command: "pyright-langserver", args: ["--stdio"] },
  { language: "python", extensions: [".py", ".pyi"], command: "pylsp" },
  { language: "go", extensions: [".go"], command: "gopls" },
  { language: "rust", extensions: [".rs"], command: "rust-analyzer" },
];

export interface LspPoolOptions {
  root: string;
  /** The server table. Default `KNOWN_SERVERS`; given, it replaces the table. */
  servers?: ReadonlyArray<LspServerSpec>;
  /** For definition, references and hover. Default 15 s. */
  requestTimeoutMs?: number;
  /** For `initialize`. Default 60 s: some servers index the project first. */
  startTimeoutMs?: number;
  /** How long to wait for a server to publish diagnostics for a changed file. Default 10 s. */
  diagnosticsTimeoutMs?: number;
  /** After an unversioned publish, how long to wait for a later one before taking it. Default 250 ms. */
  settleMs?: number;
  /** The `PATH` searched for servers. Default `process.env.PATH`. */
  path?: string;
  /**
   * Whether the project's own binaries may run: its `node_modules/.bin` is
   * searched first, and `PATH` entries inside the project count. Default
   * false: servers come only from absolute `PATH` entries outside the
   * project, so a repository cannot put its own server in the way before
   * the user has trusted it.
   */
  trusted?: boolean;
}

export interface LspServerStatus {
  language: string;
  command: string;
  /** The binary that runs, absent when it is not installed. */
  binary?: string;
  state: "not installed" | "stopped" | "starting" | "ready" | "unavailable";
  pid?: number;
  /** Why it is unavailable. */
  reason?: string;
}

export interface LspPool extends SemanticProvider {
  /** Every language in the table and the state of its server. */
  status(): LspServerStatus[];
}

/** Process groups started by any pool and not yet stopped, so an exiting host leaves none behind. */
const liveGroups = new Set<number>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const pid of liveGroups) killGroup(pid, "SIGKILL");
  });
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether `path`, followed through links, is the project root or inside it. */
function insideRoot(root: string, path: string): boolean {
  let real = resolve(path);
  try { real = realpathSync(real); } catch { /* a missing path: judged as written */ }
  let base = resolve(root);
  try { base = realpathSync(base); } catch { /* as written */ }
  return real === base || real.startsWith(base + sep);
}

/**
 * The binary for a command. Untrusted (the default): absolute `PATH` entries
 * outside the project only, and an absolute command only when it lies
 * outside the project. Trusted: the project's `node_modules/.bin` first,
 * then every absolute `PATH` entry.
 */
export function resolveServer(root: string, command: string, searchPath = process.env.PATH ?? "", options: { trusted?: boolean } = {}): string | undefined {
  const trusted = options.trusted ?? false;
  if (isAbsolute(command)) return executable(command) && (trusted || !insideRoot(root, command)) ? command : undefined;
  if (command.includes("/") || command.includes("\\")) return undefined;
  if (trusted) {
    const local = join(root, "node_modules", ".bin", command);
    if (executable(local)) return local;
  }
  // A relative PATH entry would resolve against the project; only absolute ones are searched.
  for (const directory of searchPath.split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    if (!trusted && insideRoot(root, directory)) continue;
    const candidate = join(directory, command);
    if (executable(candidate) && (trusted || !insideRoot(root, candidate))) return candidate;
  }
  return undefined;
}

interface LspPosition { line: number; character: number }
interface LspRange { start: LspPosition; end: LspPosition }
interface LspDiagnostic { range: LspRange; severity?: number; code?: string | number; source?: string; message: string }
interface Published { version: number | undefined; diagnostics: LspDiagnostic[]; seq: number; at: number }
interface OpenDocument { uri: string; absolute: string; path: string; version: number; text: string; stamp: string; changedSeq: number }

function stampOf(absolute: string): string {
  try {
    const stat = statSync(absolute);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

const SEVERITY: Record<number, CodeDiagnostic["severity"]> = { 1: "error", 2: "warning", 3: "info", 4: "info" };

function hoverText(contents: unknown): string | undefined {
  const part = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object" && "value" in value) return String((value as { value: unknown }).value);
    return "";
  };
  const text = (Array.isArray(contents) ? contents.map(part) : [part(contents)])
    .join("\n\n")
    .split("\n")
    .filter((line) => !/^\s*```\w*\s*$/.test(line))
    .join("\n")
    .trim();
  if (!text) return undefined;
  return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
}

class Server {
  state: "stopped" | "starting" | "ready" | "unavailable" = "stopped";
  reason: string | undefined;
  child: ChildProcessWithoutNullStreams | undefined;
  private connection: JsonRpcConnection | undefined;
  private starting: Promise<void> | undefined;
  private capabilities: Record<string, unknown> = {};
  private crashes = 0;
  private stopping = false;
  private seq = 0;
  private stderr = "";
  private readonly documents = new Map<string, OpenDocument>();
  private readonly published = new Map<string, Published>();
  private readonly pulled = new Map<string, { resultId?: string; items: LspDiagnostic[] }>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    readonly spec: LspServerSpec,
    readonly binary: string,
    private readonly root: string,
    private readonly options: Required<Omit<LspPoolOptions, "root" | "servers" | "path" | "trusted">>,
  ) {}

  get name(): string {
    return this.spec.command;
  }

  /** The running server, started or restarted as needed. */
  async ensure(): Promise<JsonRpcConnection> {
    if (this.state === "unavailable") throw new Error(this.reason!);
    if (this.state === "ready" && this.connection) return this.connection;
    this.starting ??= this.start().finally(() => { this.starting = undefined; });
    await this.starting;
    if (this.state !== "ready" || !this.connection) throw new Error(this.reason ?? `${this.name} did not start.`);
    return this.connection;
  }

  private start(): Promise<void> {
    this.state = "starting";
    this.stderr = "";
    this.documents.clear();
    this.published.clear();
    this.pulled.clear();
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.spec.env };
    // Inherited, it makes a nested `node --test` pass whatever happens.
    delete env.NODE_TEST_CONTEXT;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.binary, [...(this.spec.args ?? [])], { cwd: this.root, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (cause) {
      this.crashed(`could not be started: ${cause instanceof Error ? cause.message : String(cause)}`);
      return Promise.resolve();
    }
    this.child = child;
    if (child.pid !== undefined) {
      installExitHook();
      liveGroups.add(child.pid);
    }
    const connection = new JsonRpcConnection(child.stdout, child.stdin);
    this.connection = connection;
    child.stderr.on("data", (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString("utf8")).slice(-2000); });
    child.on("error", (cause) => this.exited(child, connection, `could not be started: ${cause.message}`));
    child.on("exit", (code, signal) => this.exited(child, connection, `exited (${signal ?? `code ${code}`})`));

    connection.onNotification("textDocument/publishDiagnostics", (params) => {
      const { uri, version, diagnostics } = params as { uri: string; version?: number; diagnostics: LspDiagnostic[] };
      this.published.set(uri, { version: typeof version === "number" ? version : undefined, diagnostics: diagnostics ?? [], seq: ++this.seq, at: Date.now() });
      for (const listener of this.listeners.get(uri) ?? []) listener();
    });
    connection.onRequest("workspace/configuration", (params) => {
      const items = (params as { items?: Array<{ section?: string }> }).items ?? [];
      return items.map((item) => (item.section !== undefined ? this.spec.settings?.[item.section] ?? null : null));
    });
    connection.onRequest("client/registerCapability", () => null);
    connection.onRequest("client/unregisterCapability", () => null);
    connection.onRequest("window/workDoneProgress/create", () => null);
    connection.onRequest("window/showMessageRequest", () => null);
    connection.onRequest("workspace/workspaceFolders", () => [{ uri: toUri(this.root), name: "root" }]);

    const rootUri = toUri(this.root);
    return connection.request<{ capabilities?: Record<string, unknown> }>("initialize", {
      processId: process.pid,
      clientInfo: { name: "lether" },
      rootUri,
      rootPath: this.root,
      workspaceFolders: [{ uri: rootUri, name: "root" }],
      initializationOptions: this.spec.initializationOptions,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: false, willSave: false, willSaveWaitUntil: false },
          publishDiagnostics: { relatedInformation: false, versionSupport: true },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
          hover: { contentFormat: ["plaintext", "markdown"] },
          definition: { linkSupport: true },
          references: {},
        },
        window: { workDoneProgress: false },
      },
    }, { timeoutMs: this.options.startTimeoutMs }).then(
      (result) => {
        if (this.connection !== connection) return;
        this.capabilities = result?.capabilities ?? {};
        connection.notify("initialized", {});
        this.state = "ready";
      },
      (cause: unknown) => {
        if (this.connection !== connection) return;
        const detail = cause instanceof RpcTimeoutError ? `did not answer initialize within ${this.options.startTimeoutMs} ms` : cause instanceof Error ? cause.message : String(cause);
        // Count it as a crash: kill it and let the exit handler do the accounting.
        this.reason = detail;
        if (child.pid === undefined) {
          this.crashed(detail);
          return undefined;
        }
        killGroup(child.pid, "SIGKILL");
        // Wait for the exit, so the crash is counted before the caller is answered.
        return new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("exit", () => resolve());
        });
      },
    );
  }

  private exited(child: ChildProcessWithoutNullStreams, connection: JsonRpcConnection, how: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.connection = undefined;
    if (child.pid !== undefined) {
      // Its children share the group and outlive it otherwise.
      killGroup(child.pid, "SIGKILL");
      liveGroups.delete(child.pid);
    }
    const detail = this.reason && this.state === "starting" ? this.reason : how;
    connection.close(new Error(`${this.name} ${detail}`));
    for (const listeners of this.listeners.values()) for (const listener of listeners) listener();
    if (this.stopping) {
      this.state = "stopped";
      return;
    }
    this.crashed(detail);
  }

  private crashed(detail: string): void {
    this.crashes++;
    const tail = this.stderr.trim().split("\n").slice(-3).join(" | ");
    if (this.crashes >= 2) {
      this.state = "unavailable";
      this.reason = `${this.name} failed twice (last: ${detail}${tail ? `; stderr: ${tail}` : ""}). Semantic answers for ${this.spec.language} files are unavailable for the rest of this session; use grep and read instead.`;
    } else {
      this.state = "stopped";
      this.reason = `${this.name} ${detail}${tail ? `; stderr: ${tail}` : ""}`;
    }
  }

  /** One operation at a time per document, so a before-snapshot is not overtaken by an after. */
  async locked<T>(uri: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(uri) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => undefined);
    this.locks.set(uri, settled);
    try {
      return await next;
    } finally {
      if (this.locks.get(uri) === settled) this.locks.delete(uri);
    }
  }

  languageId(absolute: string): string {
    return this.spec.languageIds?.[extname(absolute).toLowerCase()] ?? this.spec.language;
  }

  /** Bring the server's copy of a document to `text`. */
  sync(connection: JsonRpcConnection, absolute: string, path: string, text: string): OpenDocument {
    const uri = toUri(absolute);
    const open = this.documents.get(uri);
    if (!open) {
      const document: OpenDocument = { uri, absolute, path, version: 1, text, stamp: stampOf(absolute), changedSeq: ++this.seq };
      this.documents.set(uri, document);
      connection.notify("textDocument/didOpen", { textDocument: { uri, languageId: this.languageId(absolute), version: 1, text } });
      return document;
    }
    if (open.text !== text) {
      open.version++;
      open.text = text;
      open.changedSeq = ++this.seq;
      connection.notify("textDocument/didChange", { textDocument: { uri, version: open.version }, contentChanges: [{ text }] });
    }
    open.stamp = stampOf(absolute);
    return open;
  }

  /** Re-send open documents that changed on disk since the server last saw them; close deleted ones. */
  refresh(connection: JsonRpcConnection, except: ReadonlySet<string>): void {
    for (const document of [...this.documents.values()]) {
      if (except.has(document.uri)) continue;
      const stamp = stampOf(document.absolute);
      if (stamp === document.stamp) continue;
      if (stamp === "missing") {
        this.documents.delete(document.uri);
        this.published.delete(document.uri);
        connection.notify("textDocument/didClose", { textDocument: { uri: document.uri } });
        continue;
      }
      try {
        this.sync(connection, document.absolute, document.path, readFileSync(document.absolute, "utf8"));
      } catch {
        // Unreadable now; the next question will try again.
      }
    }
  }

  document(uri: string): OpenDocument | undefined {
    return this.documents.get(uri);
  }

  /** Diagnostics for an open document at its current version. */
  async diagnosticsFor(connection: JsonRpcConnection, document: OpenDocument, signal?: AbortSignal): Promise<LspDiagnostic[]> {
    if (this.capabilities.diagnosticProvider) {
      const previous = this.pulled.get(document.uri);
      const report = await connection.request<{ kind: "full" | "unchanged"; resultId?: string; items?: LspDiagnostic[] }>(
        "textDocument/diagnostic",
        { textDocument: { uri: document.uri }, ...(previous?.resultId ? { previousResultId: previous.resultId } : {}) },
        { timeoutMs: this.options.diagnosticsTimeoutMs, ...(signal ? { signal } : {}) },
      );
      const items = report?.kind === "unchanged" && previous ? previous.items : report?.items ?? [];
      this.pulled.set(document.uri, { ...(report?.resultId ? { resultId: report.resultId } : {}), items });
      return items;
    }
    return this.waitForPublish(document, signal);
  }

  private current(document: OpenDocument): Published | undefined {
    const entry = this.published.get(document.uri);
    if (!entry) return undefined;
    const fresh = entry.version !== undefined ? entry.version === document.version : entry.seq > document.changedSeq;
    return fresh ? entry : undefined;
  }

  private waitForPublish(document: OpenDocument, signal?: AbortSignal): Promise<LspDiagnostic[]> {
    const ready = this.current(document);
    // A versioned publish for this version is final; an unversioned one is taken once no other has followed it for `settleMs`.
    if (ready && (ready.version !== undefined || Date.now() - ready.at >= this.options.settleMs)) return Promise.resolve(ready.diagnostics);
    return new Promise((resolve, reject) => {
      let settleTimer: NodeJS.Timeout | undefined;
      const listeners = this.listeners.get(document.uri) ?? new Set<() => void>();
      this.listeners.set(document.uri, listeners);
      const finish = (outcome: () => void) => {
        clearTimeout(deadline);
        clearTimeout(settleTimer);
        listeners.delete(check);
        signal?.removeEventListener("abort", onAbort);
        outcome();
      };
      const check = () => {
        if (this.documents.get(document.uri) !== document) {
          finish(() => reject(new Error(this.reason ?? `${this.name} stopped before publishing diagnostics for ${document.path}.`)));
          return;
        }
        const entry = this.current(document);
        if (!entry) return;
        if (entry.version !== undefined) return finish(() => resolve(entry.diagnostics));
        clearTimeout(settleTimer);
        const wait = Math.max(0, this.options.settleMs - (Date.now() - entry.at));
        settleTimer = setTimeout(() => finish(() => resolve(this.current(document)?.diagnostics ?? entry.diagnostics)), wait);
      };
      const onAbort = () => finish(() => reject(abortError()));
      const deadline = setTimeout(() => {
        const entry = this.current(document);
        if (entry) finish(() => resolve(entry.diagnostics));
        else finish(() => reject(new RpcTimeoutError(`${this.name} published no diagnostics for ${document.path} within ${this.options.diagnosticsTimeoutMs} ms`)));
      }, this.options.diagnosticsTimeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      listeners.add(check);
      check();
    });
  }

  request<T>(connection: JsonRpcConnection, method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    return connection.request<T>(method, params, { timeoutMs: this.options.requestTimeoutMs, ...(signal ? { signal } : {}) });
  }

  status(): Omit<LspServerStatus, "language" | "command"> {
    return { binary: this.binary, state: this.state, ...(this.child?.pid !== undefined ? { pid: this.child.pid } : {}), ...(this.state === "unavailable" && this.reason ? { reason: this.reason } : {}) };
  }

  /** Ask the server to shut down, then take its whole process group. */
  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    const connection = this.connection;
    if (!child) return;
    const gone = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once("exit", () => resolve());
    });
    if (connection && this.state === "ready") {
      try {
        await connection.request("shutdown", null, { timeoutMs: 1500 });
        connection.notify("exit", null);
      } catch {
        // Not answering: it is killed below.
      }
    }
    const grace = setTimeout(() => { if (child.pid !== undefined) killGroup(child.pid, "SIGTERM"); }, 1000);
    const last = setTimeout(() => { if (child.pid !== undefined) killGroup(child.pid, "SIGKILL"); }, 3000);
    await gone;
    clearTimeout(grace);
    clearTimeout(last);
    if (child.pid !== undefined) {
      killGroup(child.pid, "SIGKILL");
      liveGroups.delete(child.pid);
    }
    this.state = "stopped";
  }
}

export function createLspPool(options: LspPoolOptions): LspPool {
  const root = realRoot(options.root);
  const table = options.servers ?? KNOWN_SERVERS;
  const settings = {
    requestTimeoutMs: options.requestTimeoutMs ?? 15_000,
    startTimeoutMs: options.startTimeoutMs ?? 60_000,
    diagnosticsTimeoutMs: options.diagnosticsTimeoutMs ?? 10_000,
    settleMs: options.settleMs ?? 250,
  };
  const searchPath = options.path ?? process.env.PATH ?? "";
  const trusted = options.trusted ?? false;
  /** Language to its server, or null when none in the table is installed. Resolved once. */
  const servers = new Map<string, Server | null>();
  let disposed = false;

  function serverForLanguage(language: string): Server | undefined {
    if (!servers.has(language)) {
      let found: Server | null = null;
      for (const spec of table) {
        if (spec.language !== language) continue;
        const binary = resolveServer(root, spec.command, searchPath, { trusted });
        if (binary) { found = new Server(spec, binary, root, settings); break; }
      }
      servers.set(language, found);
    }
    return servers.get(language) ?? undefined;
  }

  function serverFor(path: string): Server | undefined {
    if (disposed || !looksInside(root, path)) return undefined;
    const extension = extname(path).toLowerCase();
    for (const spec of table) {
      if (!spec.extensions.includes(extension)) continue;
      const server = serverForLanguage(spec.language);
      if (server) return server;
    }
    return undefined;
  }

  /** The file as it is on disk now, read before anything else can change it. */
  function snapshot(path: string): { absolute: string; path: string; text: string } {
    const absolute = confine(root, path);
    return { absolute, path: toRelative(root, absolute)!, text: readFileSync(absolute, "utf8") };
  }

  function lineText(text: string, line: number): string {
    return splitLines(text)[line] ?? "";
  }

  function toPosition(text: string, at: CodePosition): LspPosition {
    const lines = splitLines(text);
    if (at.line < 1 || at.line > lines.length) throw new Error(`${at.path} has ${lines.length} lines; there is no line ${at.line}.`);
    return { line: at.line - 1, character: columnToUtf16(lines[at.line - 1]!, at.column) };
  }

  /** Text of a file a result points at: the server's copy when open, else disk, only inside the root. */
  function textOf(server: Server, absolute: string): string | undefined {
    const open = server.document(toUri(absolute));
    if (open) return open.text;
    try {
      return readFileSync(confine(root, absolute), "utf8");
    } catch {
      return undefined;
    }
  }

  function toLocations(server: Server, result: unknown): CodeLocation[] {
    const entries = result === null || result === undefined ? [] : Array.isArray(result) ? result : [result];
    const out: CodeLocation[] = [];
    const seen = new Set<string>();
    const texts = new Map<string, string | undefined>();
    for (const entry of entries as Array<Record<string, unknown>>) {
      const uri = (entry.targetUri ?? entry.uri) as string | undefined;
      const range = (entry.targetSelectionRange ?? entry.range) as LspRange | undefined;
      if (!uri || !range) continue;
      const absolute = fromUri(uri);
      if (!absolute) continue;
      const path = toRelative(root, absolute);
      if (!path) continue;
      if (!texts.has(absolute)) texts.set(absolute, textOf(server, absolute));
      const text = texts.get(absolute);
      const startLine = text !== undefined ? lineText(text, range.start.line) : undefined;
      const endLine = text !== undefined ? lineText(text, range.end.line) : undefined;
      const location: CodeLocation = {
        path,
        line: range.start.line + 1,
        column: startLine !== undefined ? utf16ToColumn(startLine, range.start.character) : range.start.character + 1,
        endLine: range.end.line + 1,
        endColumn: endLine !== undefined ? utf16ToColumn(endLine, range.end.character) : range.end.character + 1,
      };
      const shown = preview(startLine);
      if (shown) location.preview = shown;
      const key = `${path}:${location.line}:${location.column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(location);
    }
    return out;
  }

  async function ask<T>(at: CodePosition, method: string, extra: Record<string, unknown>, signal: AbortSignal | undefined, convert: (server: Server, result: unknown) => T): Promise<T> {
    const server = serverFor(at.path);
    if (!server) throw new Error(`No language server is installed for ${at.path}.`);
    const file = snapshot(at.path);
    const position = toPosition(file.text, at);
    const connection = await server.ensure();
    const document = server.sync(connection, file.absolute, file.path, file.text);
    server.refresh(connection, new Set([document.uri]));
    const result = await server.request<unknown>(connection, method, { textDocument: { uri: document.uri }, position, ...extra }, signal);
    return convert(server, result);
  }

  return {
    supports(path) {
      const server = serverFor(path);
      return server !== undefined && server.state !== "unavailable";
    },

    definition(at, signal) {
      return ask(at, "textDocument/definition", {}, signal, toLocations);
    },

    references(at, signal) {
      return ask(at, "textDocument/references", { context: { includeDeclaration: true } }, signal, toLocations);
    },

    hover(at, signal) {
      return ask(at, "textDocument/hover", {}, signal, (_server, result) => hoverText((result as { contents?: unknown } | null)?.contents));
    },

    async diagnostics(paths, signal) {
      // Read every file now, before awaiting anything: a caller that asks just
      // before an edit must get the file as it was.
      const files: Array<{ server: Server; file: { absolute: string; path: string; text: string } }> = [];
      for (const path of paths) {
        confine(root, path);
        const server = serverFor(path);
        if (!server || server.state === "unavailable") continue;
        const absolute = confine(root, path);
        if (!existsSync(absolute)) continue;
        files.push({ server, file: snapshot(path) });
      }
      const results = await Promise.all(files.map(({ server, file }) => server.locked(toUri(file.absolute), async () => {
        const connection = await server.ensure();
        const document = server.sync(connection, file.absolute, file.path, file.text);
        server.refresh(connection, new Set([document.uri]));
        const found = await server.diagnosticsFor(connection, document, signal);
        return found.map((diagnostic): CodeDiagnostic => {
          const line = lineText(file.text, diagnostic.range.start.line);
          return {
            path: file.path,
            line: diagnostic.range.start.line + 1,
            column: utf16ToColumn(line, diagnostic.range.start.character),
            severity: SEVERITY[diagnostic.severity ?? 1] ?? "error",
            message: diagnostic.message,
            ...(diagnostic.source ? { source: diagnostic.source } : {}),
            ...(diagnostic.code !== undefined && diagnostic.code !== null ? { code: String(diagnostic.code) } : {}),
          };
        });
      })));
      return results.flat();
    },

    status() {
      const languages = [...new Set(table.map((spec) => spec.language))];
      return languages.map((language): LspServerStatus => {
        const server = serverForLanguage(language);
        const command = table.find((spec) => spec.language === language)!.command;
        if (!server) return { language, command, state: "not installed" };
        return { language, command: server.spec.command, ...server.status() };
      });
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      await Promise.all([...servers.values()].map((server) => server?.stop()));
    },
  };
}
