/** `lether mcp`: the MCP servers a session of this project would know, and their sign-in. */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMcpServer, hashContent, listMcpServers, loginMcpServer, logoutMcpServer, type McpServerEntry, type McpServerStatus } from "lether";
import { UsageError, str, type Values } from "../args.js";
import { projectContext, type ProjectContext } from "../context.js";
import { homeOf, message, projectRoot, write, type MainIo } from "../io.js";

/** Where a session keeps tool lists for this project: the workbench's default state directory. */
function cacheDir(root: string): string {
  return join(tmpdir(), "lether", hashContent(root));
}

/** A project or plugin server runs only once the project is trusted with exactly this definition. */
function approver(context: ProjectContext): (entry: McpServerEntry) => boolean {
  const status = context.trust();
  const hashes = new Set(status.items.filter((item) => item.kind === "mcp-server").map((item) => item.hash));
  return (entry) => status.state === "trusted" && hashes.has(entry.hash);
}

function line(server: McpServerStatus): string {
  const state = server.error ? `error: ${server.error}` : server.approval === "unapproved" ? "not approved (trust the project to start it)" : server.approval;
  const signIn = server.signedIn === undefined ? "" : server.signedIn ? "  signed in" : "  not signed in";
  const tools = server.tools ? `\n  tools: ${server.tools.join(", ") || "none"}` : "";
  return `${server.name.padEnd(20)} ${server.transport.padEnd(5)} ${server.source} ${server.origin}  ${state}${signIn}${tools}`;
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new UsageError(`${flag} ${value}: give a positive whole number.`, "mcp");
  return number;
}

export async function mcpCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  const [action = "list", name, ...extra] = positionals;
  if (extra.length) throw new UsageError(`Unexpected ${extra.join(" ")}.`, "mcp");
  const root = projectRoot(io, str(values.cwd));
  const home = homeOf(io);
  const timeoutMs = positiveInt(str(values.timeout), "--timeout");
  const port = positiveInt(str(values.port), "--port");
  const context = await projectContext({ root, home, env: io.env });
  const base = { root: context.root, home, env: io.env, extraServers: context.serverGroups };
  try {
    if (action === "list" || (action === "status" && !name)) {
      const { servers, shadowed, problems } = await listMcpServers({ ...base, cacheDir: cacheDir(context.root), approved: approver(context) });
      if (values.json) {
        write(io.stdout, JSON.stringify({ servers, shadowed: shadowed.map((entry) => ({ name: entry.name, source: entry.source, origin: entry.origin })), problems }));
        return 0;
      }
      const lines = servers.length ? servers.map(line) : ["No MCP servers are configured (.mcp.json, ~/.lether/mcp.json, settings or plugins)."];
      for (const entry of shadowed) lines.push(`${entry.name} from ${entry.origin} is shadowed by a nearer definition`);
      for (const problem of problems) lines.push(`problem: ${problem}`);
      write(io.stdout, lines.join("\n"));
      return problems.length ? 1 : 0;
    }
    switch (action) {
      case "status": {
        const check = await checkMcpServer(name!, { ...base, cacheDir: cacheDir(context.root), approved: approver(context), ...(timeoutMs ? { timeoutMs } : {}) });
        if (values.json) write(io.stdout, JSON.stringify(check));
        else if (check.ok) write(io.stdout, `${check.name}: connected; tools: ${check.tools?.join(", ") || "none"}`);
        else write(io.stdout, `${check.name}: ${check.error}${check.stderr ? `\n${check.stderr}` : ""}`);
        return check.ok ? 0 : 1;
      }
      case "login": {
        if (!name) throw new UsageError("lether mcp login needs a server name.", "mcp");
        await loginMcpServer(name, {
          ...base, approved: approver(context),
          onProgress: (text) => write(io.stderr, text),
          ...(values["no-browser"] ? { onAuthorizeUrl: (url: URL) => write(io.stderr, `Open this address to sign in:\n${url.href}`) } : {}),
          ...(port ? { port } : {}),
          ...(timeoutMs ? { timeoutMs } : {}),
        });
        write(io.stdout, `Signed in to ${name}; its tokens are stored under ~/.lether/credentials.`);
        return 0;
      }
      case "logout": {
        if (!name) throw new UsageError("lether mcp logout needs a server name.", "mcp");
        const had = await logoutMcpServer(name, base);
        write(io.stdout, had ? `Signed out of ${name}; its tokens were deleted.` : `No tokens were stored for ${name}.`);
        return 0;
      }
      default:
        throw new UsageError(`Unknown mcp action ${action}.`, "mcp");
    }
  } catch (cause) {
    if (cause instanceof UsageError) throw cause;
    write(io.stderr, `lether: ${message(cause)}`);
    return 1;
  }
}
