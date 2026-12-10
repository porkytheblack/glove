/**
 * Connections to MCP servers for one session: opened on first use, reused,
 * closed together. Also the on-disk cache of each server's tool list, keyed
 * by configuration hash, so tools can be offered before anything starts.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { connectMcpEntry, type ConnectedMcpServerConnection, type McpAdapter, type McpCatalogueEntry, type McpPromptDef, type McpToolDef } from "glove-mcp";
import { redact, resolveServer, type McpServerEntry, type ResolvedServer } from "./config.js";
import { NotLoggedInError, loginCommand, mcpCredentialStore, storedAccessToken } from "./credentials.js";

/** What is known about a server without connecting to it. */
export interface CachedServer {
  version: 1;
  name: string;
  hash: string;
  tools: McpToolDef[];
  resources: boolean;
  prompts: McpPromptDef[];
  /** First line of the server's own instructions, when it gave any. */
  summary?: string;
}

export function cachePath(cacheDir: string, entry: Pick<McpServerEntry, "name" | "hash">): string {
  return join(cacheDir, "mcp", `${entry.name}-${entry.hash.slice(0, 16)}.json`);
}

export function readCache(cacheDir: string, entry: McpServerEntry): CachedServer | undefined {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(cacheDir, entry), "utf8")) as CachedServer;
    if (parsed.version !== 1 || parsed.hash !== entry.hash || !Array.isArray(parsed.tools)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function writeCache(cacheDir: string, cached: CachedServer): void {
  const path = cachePath(cacheDir, cached);
  mkdirSync(join(cacheDir, "mcp"), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(cached, null, 2));
  renameSync(temporary, path);
}

/** Server-supplied text is redacted of every secret before it is cached or shown. */
function redactValue<T>(value: T, secrets: ReadonlyArray<string>): T {
  if (!secrets.length) return value;
  return JSON.parse(redact(JSON.stringify(value), secrets)) as T;
}

export function isAuthFailure(cause: unknown): boolean {
  if (cause instanceof NotLoggedInError) return true;
  if (!cause || typeof cause !== "object") return false;
  const { code, status, name, message } = cause as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
  if (code === 401 || status === 401 || name === "UnauthorizedError") return true;
  return typeof message === "string" && (/\b401\b/.test(message) || /unauthori[sz]ed/i.test(message));
}

export class McpUnavailableError extends Error {
  constructor(readonly server: string, message: string, readonly auth: boolean) {
    super(message);
    this.name = "McpUnavailableError";
  }
}

export interface ConnectionOptions {
  root: string;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  cacheDir: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  clientInfo?: { name: string; version: string };
  /** The last word on whether an entry may start: approval, checked again here. */
  mayStart: (entry: McpServerEntry) => boolean;
  /**
   * A server's tools as listed on connecting, and again each time it announces that its tool list
   * changed (`notifications/tools/list_changed`). The listing is redacted and cached first.
   */
  listed?: (entry: McpServerEntry, cached: CachedServer) => void;
}

export interface Live {
  connection: ConnectedMcpServerConnection;
  secrets: string[];
  /**
   * True once the connection closed: the server exited or the transport ended. A call that fails
   * with this set was cut off mid-way; the next call connects again.
   */
  closed: boolean;
}

const LOG_LIMIT = 1_000_000;

/** How much error output may wait for a line end before it is written anyway. */
const LINE_LIMIT = 64 * 1024;

/**
 * A server's error output, written to its log redacted. Output arrives in chunks that can split a
 * secret, so text is held back until a line ends; a line that never ends is written once it grows
 * past LINE_LIMIT, keeping back enough of its tail to finish any secret that straddles the cut.
 */
export class StderrLog {
  private carry = "";
  private readonly decoder = new StringDecoder("utf8");
  private readonly keep: number;
  private ended = false;

  constructor(private readonly path: string, private readonly secrets: ReadonlyArray<string>) {
    this.keep = Math.max(0, ...secrets.map((secret) => secret.length - 1));
  }

  write(chunk: Buffer | string): void {
    if (this.ended) return;
    this.carry += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const cut = this.carry.lastIndexOf("\n");
    if (cut >= 0) {
      this.append(this.carry.slice(0, cut + 1));
      this.carry = this.carry.slice(cut + 1);
    }
    if (this.carry.length > LINE_LIMIT) {
      // Redact first, so a secret wholly inside the part written is caught, then hold back a tail
      // long enough to hold the start of a secret that continues in the next chunk.
      this.carry = redact(this.carry, this.secrets);
      const at = this.carry.length - this.keep;
      this.append(this.carry.slice(0, at));
      this.carry = this.carry.slice(at);
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    const rest = this.carry + this.decoder.end();
    this.carry = "";
    if (rest) this.append(rest);
  }

  private append(text: string): void {
    try {
      let size = 0;
      try { size = statSync(this.path).size; } catch { /* not written yet */ }
      if (size > LOG_LIMIT) return;
      appendFileSync(this.path, redact(text, this.secrets));
    } catch { /* the log is a convenience; never let it break a call */ }
  }
}

export class McpConnections {
  private readonly live = new Map<string, Promise<Live>>();
  /** Servers that would not start, with the reason. Not retried in this session. */
  private readonly failed = new Map<string, string>();
  /** Servers whose connection closed on its own, with when; cleared when one connects again. */
  private readonly stoppedAt = new Map<string, string>();
  private closed = false;

  constructor(private readonly options: ConnectionOptions) {}

  logPath(name: string): string {
    return join(this.options.cacheDir, "mcp", "logs", `${name}.log`);
  }

  /** Why a server is unavailable for the rest of the session, if it is. */
  failure(name: string): string | undefined {
    return this.failed.get(name);
  }

  /**
   * Why a server that was running is not connected now: it exited or closed the connection on
   * its own. It is started again on its next call.
   */
  stopped(name: string): string | undefined {
    const at = this.stoppedAt.get(name);
    return at === undefined ? undefined : `${name} stopped unexpectedly at ${at}; it is started again on its next call.`;
  }

  /** The connection for an entry, opened on the first call. Throws McpUnavailableError. */
  async connection(entry: McpServerEntry): Promise<Readonly<Live>> {
    return this.get(entry);
  }

  private get(entry: McpServerEntry): Promise<Live> {
    if (this.closed) return Promise.reject(new McpUnavailableError(entry.name, "The session has ended.", false));
    const failure = this.failed.get(entry.name);
    if (failure) return Promise.reject(new McpUnavailableError(entry.name, failure, false));
    let pending = this.live.get(entry.name);
    if (!pending) {
      const slot: { pending?: Promise<Live> } = {};
      pending = this.open(entry, slot);
      slot.pending = pending;
      this.live.set(entry.name, pending);
      pending.catch(() => { if (this.live.get(entry.name) === pending) this.live.delete(entry.name); });
    }
    return pending;
  }

  /** Drop a connection whose credentials were refused, so the next call connects again with fresh ones. */
  async reset(entry: McpServerEntry): Promise<void> {
    const pending = this.live.get(entry.name);
    this.live.delete(entry.name);
    if (pending) await pending.then((live) => live.connection.close()).catch(() => undefined);
  }

  private async open(entry: McpServerEntry, slot: { pending?: Promise<Live> }): Promise<Live> {
    if (!this.options.mayStart(entry)) {
      throw new McpUnavailableError(entry.name, `${entry.name} is defined by the ${entry.source} (${entry.origin}) and has not been approved, so it was not started.`, false);
    }
    const { root, env, home } = this.options;
    let resolved: ResolvedServer;
    try {
      resolved = resolveServer(entry, env, root);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.failed.set(entry.name, message);
      throw new McpUnavailableError(entry.name, message, false);
    }
    const secrets = [...resolved.secrets];
    const { transport } = resolved;
    let token: string | undefined;
    if (transport.kind === "http" && !Object.keys(transport.headers).some((key) => key.toLowerCase() === "authorization")) {
      token = await storedAccessToken(mcpCredentialStore(home), entry.name, transport.url).catch(() => undefined);
      if (token) secrets.push(token);
    }
    const adapter: McpAdapter = {
      identifier: `lether:${entry.name}`,
      getActive: async () => [entry.name],
      activate: async () => undefined,
      deactivate: async () => undefined,
      getStdioEnvironment: async () => (transport.kind === "stdio" ? transport.env : {}),
      getAuthHeaders: async () => {
        if (transport.kind !== "http") return {};
        if (token) return { ...transport.headers, Authorization: `Bearer ${token}` };
        if (entry.definition.oauth && !Object.keys(transport.headers).some((key) => key.toLowerCase() === "authorization")) {
          throw new NotLoggedInError(entry.name);
        }
        return transport.headers;
      },
    };
    const definition = entry.definition;
    const catalogueEntry = {
      id: entry.name,
      name: entry.name,
      description: entry.description ?? entry.name,
      ...(transport.kind === "stdio"
        ? { transport: { kind: "stdio" as const, command: transport.command, args: transport.args, cwd: transport.cwd } }
        : { url: transport.url }),
      ...(definition.includeTools ? { includeTools: [...definition.includeTools] } : {}),
      ...(definition.excludeTools ? { excludeTools: [...definition.excludeTools] } : {}),
      connectTimeoutMs: definition.timeout ?? this.options.connectTimeoutMs ?? 30_000,
      requestTimeoutMs: this.options.requestTimeoutMs ?? 60_000,
    } as McpCatalogueEntry;
    let connection: ConnectedMcpServerConnection;
    try {
      connection = await connectMcpEntry({ adapter, entry: catalogueEntry, clientInfo: this.options.clientInfo ?? { name: "lether", version: "0.0.1" } });
    } catch (cause) {
      const auth = isAuthFailure(cause);
      const detail = redact(cause instanceof Error ? cause.message : String(cause), secrets);
      const message = cause instanceof NotLoggedInError
        ? cause.message
        : auth
        ? `${entry.name} refused the credentials (${detail}). The user can sign in again with \`${loginCommand(entry.name)}\`.`
        : `The MCP server ${entry.name} could not be started: ${detail}. The user can see why with \`lether mcp status ${entry.name}\`${transport.kind === "stdio" ? `, which shows its error output` : ""}.`;
      // A refused sign-in may be fixed mid-session; a server that will not start is not retried.
      if (!auth) this.failed.set(entry.name, message);
      throw new McpUnavailableError(entry.name, message, auth);
    }
    if (this.closed) {
      await connection.close().catch(() => undefined);
      throw new McpUnavailableError(entry.name, "The session has ended.", false);
    }
    this.captureStderr(entry.name, connection, secrets);
    const live: Live = { connection, secrets, closed: false };
    // A server that exits (or a transport that ends) leaves the client "Not connected" for good:
    // drop the entry so the next call connects again. Only the current entry: one dropped by
    // reset or closeAll is closing on purpose. A call in flight fails; it is not retried here.
    const raw = connection.raw as { onclose?: () => void };
    const previous = raw.onclose;
    raw.onclose = () => {
      previous?.();
      if (live.closed) return;
      live.closed = true;
      if (this.closed || this.live.get(entry.name) !== slot.pending) return;
      this.live.delete(entry.name);
      this.stoppedAt.set(entry.name, new Date().toISOString());
    };
    const relist = async () => {
      const cached = await this.refreshCache(entry, connection, secrets);
      if (!this.closed) this.options.listed?.(entry, cached);
    };
    connection.onToolsChanged?.(() => relist().catch(() => undefined));
    await relist().catch(() => undefined);
    if (live.closed && !this.closed) {
      // It answered the handshake and then went away: a start that failed, not retried.
      const message = `The MCP server ${entry.name} could not be started: it exited right after starting. The user can see why with \`lether mcp status ${entry.name}\`${transport.kind === "stdio" ? `, which shows its error output` : ""}.`;
      this.failed.set(entry.name, message);
      throw new McpUnavailableError(entry.name, message, false);
    }
    this.stoppedAt.delete(entry.name);
    return live;
  }

  /** Keep a server's error output in a log the user can read, redacted and bounded. */
  private captureStderr(name: string, connection: ConnectedMcpServerConnection, secrets: string[]): void {
    const stream = (connection.raw.transport as { stderr?: NodeJS.ReadableStream | null } | undefined)?.stderr;
    if (!stream) return;
    const path = this.logPath(name);
    mkdirSync(join(this.options.cacheDir, "mcp", "logs"), { recursive: true });
    const log = new StderrLog(path, secrets);
    stream.on("data", (chunk: Buffer | string) => log.write(chunk));
    stream.on("end", () => log.end());
    stream.on("close", () => log.end());
  }

  /** List what the server offers now and store it under the entry's hash. */
  async refreshCache(entry: McpServerEntry, connection: ConnectedMcpServerConnection, secrets: string[]): Promise<CachedServer> {
    const tools = await connection.listTools();
    let prompts: McpPromptDef[] = [];
    if (connection.capabilities.prompts) prompts = (await connection.listPrompts().catch(() => ({ prompts: [] }))).prompts;
    const instructions = connection.raw.getInstructions?.();
    const summary = instructions?.split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 200);
    const cached = redactValue<CachedServer>({
      version: 1, name: entry.name, hash: entry.hash, tools, resources: connection.capabilities.resources, prompts,
      ...(summary ? { summary } : {}),
    }, secrets);
    writeCache(this.options.cacheDir, cached);
    return cached;
  }

  /** The cached listing, or connect and list when there is none. */
  async describe(entry: McpServerEntry): Promise<CachedServer> {
    const cached = readCache(this.options.cacheDir, entry);
    if (cached) return cached;
    await this.get(entry);
    const written = readCache(this.options.cacheDir, entry);
    if (!written) throw new McpUnavailableError(entry.name, `${entry.name} started but its tools could not be listed.`, false);
    return written;
  }

  /** Names of the servers with a connection open or opening. */
  connected(): string[] {
    return [...this.live.keys()];
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const pending = [...this.live.values()];
    this.live.clear();
    await Promise.all(pending.map((entry) => entry.then((live) => live.connection.close()).catch(() => undefined)));
  }
}
