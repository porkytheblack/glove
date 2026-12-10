/**
 * The MCP catalogue: server definitions from the project, the user and
 * plugins, merged into one list of entries.
 *
 * Definitions are kept as written. `${VAR}` references are checked when the
 * catalogue is read (so a missing variable is reported against its entry)
 * but only substituted when a connection opens, so resolved values never
 * sit in an entry, a cache file or a status listing.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export type McpSource = "project" | "user" | "plugin";
export type McpTransportKind = "stdio" | "http";

/** One server as written in `.mcp.json`, `~/.lether/mcp.json` or a plugin. */
export interface McpServerDefinition {
  /** `stdio` (the default when `command` is given) or `http`. `sse` is not supported. */
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  /** One line shown when servers are listed for activation. */
  description?: string;
  /** The server signs in with OAuth: `lether mcp login <name>` stores its tokens. */
  oauth?: boolean | { scope?: string; clientId?: string; port?: number };
  includeTools?: string[];
  excludeTools?: string[];
  /** Connection timeout in milliseconds. */
  timeout?: number;
}

export interface McpServerEntry {
  name: string;
  source: McpSource;
  /** The file it came from, or the plugin's name. */
  origin: string;
  transport: McpTransportKind;
  /**
   * sha256 of the name and the definition as written, before expansion: a
   * rotated secret in the environment keeps the identity, an edited
   * definition does not. Approval and the tool cache are keyed on it.
   */
  hash: string;
  definition: Readonly<McpServerDefinition>;
  description?: string;
  /** Project and plugin servers run only once the user approves this hash. */
  needsApproval: boolean;
  /** Why this entry cannot be used, when it cannot. */
  error?: string;
}

export interface McpCatalogue {
  /** One per server name, the nearest definition winning: project, then user, then plugin. */
  entries: McpServerEntry[];
  /** Definitions that lost to a nearer one with the same name. */
  shadowed: McpServerEntry[];
  /** Files or definitions that could not be read at all. */
  problems: string[];
}

export interface PluginServers {
  /** The plugin's name, or for other sources the file the servers were read from. */
  plugin: string;
  servers: Record<string, unknown>;
  /**
   * Where the servers really come from; `plugin` when omitted. Settings files
   * hand their `mcpServers` in this way, as `project` or `user`.
   */
  source?: McpSource;
}

export interface CatalogueOptions {
  /** The project root; `.mcp.json` is read from here. */
  root: string;
  /** The user's home; `<home>/.lether/mcp.json` is read. */
  home: string;
  /** The environment `${VAR}` references are checked and expanded against. */
  env: Readonly<Record<string, string | undefined>>;
  /** Server maps contributed by plugins. */
  extraServers?: ReadonlyArray<PluginServers>;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** Expand `${VAR}` and `${VAR:-default}`. Names of unset variables with no default go to `missing`. */
export function expandVariables(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
  missing: Set<string>,
  used?: Set<string>,
): string {
  return text.replace(REFERENCE, (_whole, name: string, fallback: string | undefined) => {
    const value = env[name];
    if (fallback !== undefined && (value === undefined || value === "")) return fallback;
    if (value === undefined) {
      missing.add(name);
      return "";
    }
    used?.add(value);
    return value;
  });
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).filter((key) => (value as Record<string, unknown>)[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function definitionHash(name: string, definition: unknown): string {
  return createHash("sha256").update(stable({ name, definition })).digest("hex");
}

function stringMap(value: unknown, field: string): Record<string, string> | string | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return `${field} must be an object of strings`;
  for (const [key, item] of Object.entries(value)) if (typeof item !== "string") return `${field}.${key} must be a string`;
  return value as Record<string, string>;
}

function stringList(value: unknown, field: string): string[] | string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return `${field} must be an array of strings`;
  return value as string[];
}

/** Read one raw definition into a typed one, or say what is wrong with it. */
function readDefinition(raw: unknown): { definition: McpServerDefinition; transport: McpTransportKind } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "the definition is not an object" };
  const value = raw as Record<string, unknown>;
  const definition: McpServerDefinition = {};
  for (const field of ["type", "command", "cwd", "url", "description"] as const) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== "string") return { error: `${field} must be a string` };
    definition[field] = value[field] as string;
  }
  for (const field of ["args", "includeTools", "excludeTools"] as const) {
    const list = stringList(value[field], field);
    if (typeof list === "string") return { error: list };
    if (list) definition[field] = list;
  }
  for (const field of ["env", "headers"] as const) {
    const map = stringMap(value[field], field);
    if (typeof map === "string") return { error: map };
    if (map) definition[field] = map;
  }
  if (value.oauth !== undefined) {
    if (typeof value.oauth === "boolean") definition.oauth = value.oauth;
    else if (value.oauth && typeof value.oauth === "object") {
      const oauth = value.oauth as Record<string, unknown>;
      if ((oauth.scope !== undefined && typeof oauth.scope !== "string")
        || (oauth.clientId !== undefined && typeof oauth.clientId !== "string")
        || (oauth.port !== undefined && (typeof oauth.port !== "number" || !Number.isInteger(oauth.port)))) {
        return { error: "oauth must be true or { scope?: string, clientId?: string, port?: number }" };
      }
      definition.oauth = {
        ...(oauth.scope !== undefined ? { scope: oauth.scope as string } : {}),
        ...(oauth.clientId !== undefined ? { clientId: oauth.clientId as string } : {}),
        ...(oauth.port !== undefined ? { port: oauth.port as number } : {}),
      };
    } else return { error: "oauth must be true or an object" };
  }
  if (value.timeout !== undefined) {
    if (typeof value.timeout !== "number" || !Number.isInteger(value.timeout) || value.timeout < 1) return { error: "timeout must be a positive integer (milliseconds)" };
    definition.timeout = value.timeout;
  }
  const type = (definition.type ?? (definition.url && !definition.command ? "http" : "stdio")).toLowerCase();
  if (type === "sse") return { error: "the legacy SSE transport is not supported; use the server's Streamable HTTP endpoint with type http" };
  if (type === "http" || type === "streamable-http" || type === "streamable_http") {
    if (!definition.url) return { error: "an http server needs a url" };
    return { definition, transport: "http" };
  }
  if (type !== "stdio") return { error: `unknown type ${type}` };
  if (!definition.command) return { error: "a stdio server needs a command" };
  return { definition, transport: "stdio" };
}

/** The variables a definition refers to that are unset and have no default. */
function missingVariables(definition: McpServerDefinition, env: CatalogueOptions["env"]): string[] {
  const missing = new Set<string>();
  const texts = [
    definition.command, definition.cwd, definition.url, ...(definition.args ?? []),
    ...Object.values(definition.env ?? {}), ...Object.values(definition.headers ?? {}),
  ];
  for (const text of texts) if (text !== undefined) expandVariables(text, env, missing);
  return [...missing].sort();
}

function entriesFrom(
  servers: unknown,
  source: McpSource,
  origin: string,
  env: CatalogueOptions["env"],
  problems: string[],
): McpServerEntry[] {
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    problems.push(`${origin}: mcpServers must be an object of server definitions.`);
    return [];
  }
  const entries: McpServerEntry[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!NAME.test(name) || name.includes("__")) {
      problems.push(`${origin}: server name ${JSON.stringify(name)} is not usable: use letters, digits, - and _ (no double underscore), at most 40 characters.`);
      continue;
    }
    const hash = definitionHash(name, raw);
    const read = readDefinition(raw);
    const base = { name, source, origin, hash, needsApproval: source !== "user" };
    if ("error" in read) {
      entries.push({ ...base, transport: "stdio", definition: Object.freeze({}), error: `${name} in ${origin}: ${read.error}.` });
      continue;
    }
    const missing = missingVariables(read.definition, env);
    entries.push({
      ...base,
      transport: read.transport,
      definition: Object.freeze(read.definition),
      ...(read.definition.description ? { description: read.definition.description } : {}),
      ...(missing.length ? { error: `${name} in ${origin} refers to ${missing.length === 1 ? "an environment variable that is" : "environment variables that are"} not set: ${missing.join(", ")}. Set ${missing.length === 1 ? "it" : "them"} or give a default with \${NAME:-default}.` } : {}),
    });
  }
  return entries;
}

function readFile(path: string, problems: string[]): unknown {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      problems.push(`${path}: expected an object with mcpServers.`);
      return undefined;
    }
    return (parsed as { mcpServers?: unknown }).mcpServers ?? {};
  } catch (cause) {
    problems.push(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return undefined;
  }
}

export function userConfigPath(home: string): string {
  return join(home, ".lether", "mcp.json");
}

/** Read and merge every source into one catalogue. Reads files only; starts nothing. */
export function loadMcpCatalogue(options: CatalogueOptions): McpCatalogue {
  const problems: string[] = [];
  const layers: McpServerEntry[][] = [];
  const extras = (source: McpSource) => {
    for (const extra of options.extraServers ?? []) {
      if ((extra.source ?? "plugin") === source) layers.push(entriesFrom(extra.servers, source, extra.plugin, options.env, problems));
    }
  };
  const project = readFile(join(options.root, ".mcp.json"), problems);
  if (project !== undefined) layers.push(entriesFrom(project, "project", ".mcp.json", options.env, problems));
  extras("project");
  const userPath = userConfigPath(options.home);
  const user = readFile(userPath, problems);
  if (user !== undefined) layers.push(entriesFrom(user, "user", userPath, options.env, problems));
  extras("user");
  extras("plugin");

  const entries: McpServerEntry[] = [];
  const shadowed: McpServerEntry[] = [];
  const seen = new Set<string>();
  for (const layer of layers) {
    for (const entry of layer) {
      if (seen.has(entry.name)) shadowed.push(entry);
      else {
        seen.add(entry.name);
        entries.push(entry);
      }
    }
  }
  return { entries, shadowed, problems };
}

export interface ResolvedStdio {
  kind: "stdio";
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ResolvedHttp {
  kind: "http";
  url: string;
  headers: Record<string, string>;
}

export interface ResolvedServer {
  transport: ResolvedStdio | ResolvedHttp;
  /** Values to keep out of anything shown or stored: what was substituted, and env and header values. */
  secrets: string[];
}

/**
 * Expand an entry's definition for connecting. Called at connect time only;
 * the result must not be kept, logged or shown.
 */
export function resolveServer(entry: McpServerEntry, env: CatalogueOptions["env"], root: string): ResolvedServer {
  if (entry.error) throw new Error(entry.error);
  const missing = new Set<string>();
  const used = new Set<string>();
  const expand = (text: string) => expandVariables(text, env, missing, used);
  const definition = entry.definition;
  const secrets = new Set<string>();
  let transport: ResolvedStdio | ResolvedHttp;
  if (entry.transport === "stdio") {
    const environment: Record<string, string> = {};
    for (const [key, value] of Object.entries(definition.env ?? {})) {
      environment[key] = expand(value);
      secrets.add(environment[key]!);
    }
    const cwd = definition.cwd ? expand(definition.cwd) : root;
    transport = {
      kind: "stdio",
      command: expand(definition.command!),
      args: (definition.args ?? []).map(expand),
      cwd: isAbsolute(cwd) ? cwd : resolve(root, cwd),
      env: environment,
    };
  } else {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(definition.headers ?? {})) {
      headers[key] = expand(value);
      secrets.add(headers[key]!);
      // "Bearer abc" leaks as "abc" just as well.
      const token = /^\S+\s+(\S{8,})$/.exec(headers[key]!)?.[1];
      if (token) secrets.add(token);
    }
    transport = { kind: "http", url: expand(definition.url!), headers };
  }
  if (missing.size) throw new Error(`${entry.name} refers to environment variables that are not set: ${[...missing].sort().join(", ")}.`);
  for (const value of used) secrets.add(value);
  return { transport, secrets: [...secrets].filter((value) => value.length >= 6) };
}

/** Replace every secret value in a text. Longest first, so a secret containing another is caught whole. */
export function redact(text: string, secrets: ReadonlyArray<string>): string {
  let out = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret && out.includes(secret)) out = out.split(secret).join("[redacted]");
  }
  return out;
}
