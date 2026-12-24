/**
 * What a `lether mcp` command shows: the servers, where each came from,
 * whether it is approved, cached and signed in, and, for one server, a live
 * check that shows a stdio server's error output when it will not start.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { loadMcpCatalogue, redact, resolveServer, type CatalogueOptions, type McpServerEntry, type McpSource, type McpTransportKind } from "./config.js";
import { mcpCredentialStore, storedAccessToken } from "./credentials.js";
import { McpConnections, readCache } from "./connections.js";

export interface StatusOptions extends CatalogueOptions {
  /** Where tool lists are cached: the same directory the extension uses. */
  cacheDir: string;
  approved?: (entry: McpServerEntry) => boolean | Promise<boolean>;
}

export interface McpServerStatus {
  name: string;
  source: McpSource;
  origin: string;
  transport: McpTransportKind;
  hash: string;
  description?: string;
  approval: "not-needed" | "approved" | "unapproved";
  /** Why it cannot be used: a bad definition or a missing variable. */
  error?: string;
  /** Tool names from the cache, when the server has been listed under this configuration. */
  tools?: string[];
  /** HTTP servers only: whether a token is stored for this name and URL. */
  signedIn?: boolean;
}

export async function listMcpServers(options: StatusOptions): Promise<{ servers: McpServerStatus[]; shadowed: McpServerEntry[]; problems: string[] }> {
  const catalogue = loadMcpCatalogue(options);
  const servers: McpServerStatus[] = [];
  for (const entry of catalogue.entries) {
    const cached = readCache(options.cacheDir, entry);
    let signedIn: boolean | undefined;
    if (entry.transport === "http" && !entry.error && existsSync(`${options.home}/.lether/credentials`)) {
      const resolved = resolveServer(entry, options.env, options.root).transport;
      if (resolved.kind === "http") signedIn = Boolean(await storedAccessToken(mcpCredentialStore(options.home), entry.name, resolved.url).catch(() => undefined));
    }
    servers.push({
      name: entry.name, source: entry.source, origin: entry.origin, transport: entry.transport, hash: entry.hash,
      ...(entry.description ? { description: entry.description } : {}),
      approval: !entry.needsApproval ? "not-needed" : (await options.approved?.(entry)) ? "approved" : "unapproved",
      ...(entry.error ? { error: entry.error } : {}),
      ...(cached ? { tools: cached.tools.map((tool) => tool.name) } : {}),
      ...(signedIn !== undefined ? { signedIn } : {}),
    });
  }
  return { servers, shadowed: catalogue.shadowed, problems: catalogue.problems };
}

export interface McpCheck {
  name: string;
  ok: boolean;
  tools?: string[];
  error?: string;
  /** The last lines a stdio server wrote to its error output while failing to start, redacted. */
  stderr?: string;
}

const DEFAULT_ENV_KEYS = process.platform === "win32"
  ? ["APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERNAME", "USERPROFILE", "PROGRAMFILES"]
  : ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

/** Start a stdio server the way a connection would and collect what it writes to stderr. */
function captureStartup(command: string, args: string[], cwd: string, env: Record<string, string>, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    // The same inherited set the MCP client uses, so the check sees what a session sees.
    const base: Record<string, string> = {};
    for (const key of DEFAULT_ENV_KEYS) if (process.env[key] !== undefined && !process.env[key]!.startsWith("()")) base[key] = process.env[key]!;
    let stderr = "";
    let settled = false;
    const finish = (extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(stderr + extra);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { cwd, env: { ...base, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    } catch (cause) {
      resolve(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish("\n(still running after the check's time limit; stopped)"); }, timeoutMs);
    child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString(); });
    child.stdout?.resume();
    child.on("error", (cause) => finish(`${stderr ? "\n" : ""}${cause.message}`));
    child.on("exit", (code, signal) => finish(`${stderr.endsWith("\n") || !stderr ? "" : "\n"}(exited with ${signal ?? `code ${code}`})`));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lether", version: "0.0.1" } } })}\n`);
  });
}

/** `lether mcp status <server>`: connect now, list its tools, and on failure say why. */
export async function checkMcpServer(name: string, options: StatusOptions & { timeoutMs?: number }): Promise<McpCheck> {
  const catalogue = loadMcpCatalogue(options);
  const entry = catalogue.entries.find((candidate) => candidate.name === name);
  if (!entry) return { name, ok: false, error: `There is no MCP server named ${name}.` };
  if (entry.error) return { name, ok: false, error: entry.error };
  const approved = !entry.needsApproval || Boolean(await options.approved?.(entry));
  if (!approved) return { name, ok: false, error: `${name} is defined by the ${entry.source} (${entry.origin}) and has not been approved, so it was not started.` };
  const connections = new McpConnections({
    root: options.root, home: options.home, env: options.env, cacheDir: options.cacheDir, mayStart: () => true,
    ...(options.timeoutMs !== undefined ? { connectTimeoutMs: options.timeoutMs } : {}),
  });
  try {
    const { connection } = await connections.connection(entry);
    const tools = await connection.listTools();
    return { name, ok: true, tools: tools.map((tool) => tool.name) };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    const resolved = resolveServer(entry, options.env, options.root);
    if (resolved.transport.kind !== "stdio") return { name, ok: false, error };
    const { command, args, cwd, env } = resolved.transport;
    const output = await captureStartup(command, args, cwd, env, options.timeoutMs ?? 10_000);
    const tail = redact(output, resolved.secrets).trimEnd().split("\n").slice(-40).join("\n");
    return { name, ok: false, error, ...(tail ? { stderr: tail } : {}) };
  } finally {
    await connections.closeAll();
  }
}
