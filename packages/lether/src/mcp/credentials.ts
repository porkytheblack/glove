/**
 * Credentials for MCP servers: OAuth tokens in `<home>/.lether/credentials/`,
 * readable by the user only, and the headers built from them at connect time.
 */
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { FsOAuthStore, runMcpOAuth, type OAuthStore, type RunMcpOAuthResult } from "glove-mcp/oauth";
import { loadMcpCatalogue, resolveServer, type CatalogueOptions, type McpServerEntry } from "./config.js";

export function credentialsDir(home: string): string {
  return join(home, ".lether", "credentials");
}

export function credentialsFile(home: string): string {
  return join(credentialsDir(home), "mcp-oauth.json");
}

/** The OAuth store, with its directory created at mode 0700. The file itself is written at 0600. */
export function mcpCredentialStore(home: string): FsOAuthStore {
  const dir = credentialsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* no POSIX modes on this platform */ }
  return new FsOAuthStore(credentialsFile(home));
}

/**
 * Tokens are stored under the server's name and its URL together, so a
 * project that defines a server with the same name as one the user signed
 * in to, but pointing elsewhere, is never sent the user's token.
 */
export function credentialKey(name: string, url: string): string {
  return `${name} ${url}`;
}

/** The command a person runs to sign in to a server. */
export function loginCommand(name: string): string {
  return `lether mcp login ${name}`;
}

export class NotLoggedInError extends Error {
  constructor(readonly server: string) {
    super(`${server} needs a sign-in that has not been done. The user can run \`${loginCommand(server)}\`.`);
    this.name = "NotLoggedInError";
  }
}

/** The stored access token for a server, if there is one. Never logged or returned to a model. */
export async function storedAccessToken(store: OAuthStore, name: string, url: string): Promise<string | undefined> {
  const state = await store.get(credentialKey(name, url));
  return state.tokens?.access_token || undefined;
}

export interface LoginOptions extends CatalogueOptions {
  /** Whether a project or plugin server is approved; signing in to one that is not is refused. */
  approved?: (entry: McpServerEntry) => boolean | Promise<boolean>;
  /** Show the authorization page. Default: glove-mcp opens the browser. */
  onAuthorizeUrl?: (url: URL) => void | Promise<void>;
  onProgress?: (message: string) => void;
  /** Local callback port. Default: the definition's oauth.port, else glove-mcp's default. */
  port?: number;
  timeoutMs?: number;
  clientInfo?: { name: string; version: string };
}

/** `lether mcp login <server>`: run the OAuth flow for one HTTP server and keep its tokens. */
export async function loginMcpServer(name: string, options: LoginOptions): Promise<RunMcpOAuthResult> {
  const catalogue = loadMcpCatalogue(options);
  const entry = catalogue.entries.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`There is no MCP server named ${name}. Known: ${catalogue.entries.map((item) => item.name).join(", ") || "none"}.`);
  if (entry.error) throw new Error(entry.error);
  if (entry.transport !== "http") throw new Error(`${name} is a stdio server; only HTTP servers sign in with OAuth.`);
  if (entry.needsApproval && !(await options.approved?.(entry))) {
    throw new Error(`${name} is defined by the ${entry.source} (${entry.origin}) and has not been approved, so Lether will not sign in to it.`);
  }
  const resolved = resolveServer(entry, options.env, options.root);
  if (resolved.transport.kind !== "http") throw new Error(`${name} is not an HTTP server.`);
  const oauth = typeof entry.definition.oauth === "object" ? entry.definition.oauth : {};
  const store = mcpCredentialStore(options.home);
  const port = options.port ?? oauth.port;
  const result = await runMcpOAuth({
    serverUrl: resolved.transport.url,
    store,
    key: credentialKey(name, resolved.transport.url),
    ...(oauth.scope ? { scope: oauth.scope } : {}),
    ...(oauth.clientId ? { preRegisteredClient: { client_id: oauth.clientId } } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(options.onAuthorizeUrl ? { onAuthorizeUrl: options.onAuthorizeUrl } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    clientInfo: options.clientInfo ?? { name: "lether", version: "0.0.1" },
  });
  if (existsSync(credentialsFile(options.home))) {
    try { chmodSync(credentialsFile(options.home), 0o600); } catch { /* no POSIX modes on this platform */ }
  }
  return result;
}

/** Forget a server's stored tokens. Returns whether there were any. */
export async function logoutMcpServer(name: string, options: CatalogueOptions): Promise<boolean> {
  const catalogue = loadMcpCatalogue(options);
  const entry = catalogue.entries.find((candidate) => candidate.name === name);
  if (!entry || entry.transport !== "http" || entry.error) return false;
  const url = resolveServer(entry, options.env, options.root).transport;
  if (url.kind !== "http") return false;
  const store = mcpCredentialStore(options.home);
  const key = credentialKey(name, url.url);
  const had = (await store.get(key)).tokens !== null;
  await store.delete(key);
  return had;
}
