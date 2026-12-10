/**
 * MCP tools as Lether tools: `server__tool`, behind the gateway, with a call
 * kind from the server's own annotation. The connection opens on the first
 * call, not when the tool is offered.
 */
import { z } from "zod";
import type { McpCallToolResult, McpToolDef } from "glove-mcp";
import type { LetherTool, ToolOutput } from "../gateway.js";
import { redact, type McpServerEntry } from "./config.js";
import { loginCommand } from "./credentials.js";
import { McpUnavailableError, isAuthFailure, type McpConnections } from "./connections.js";

const MAX_NAME = 64;

/** The name the model sees: `server__tool`, limited to the characters every provider accepts. */
export function bridgedName(server: string, tool: string): string {
  return `${server}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, MAX_NAME);
}

const passthrough = z.record(z.string(), z.unknown());

/** The server's JSON Schema as a zod schema, so the model is offered the real shape. */
export function schemaFor(json: Record<string, unknown> | undefined): z.ZodType<Record<string, unknown>> {
  if (!json || typeof json !== "object") return passthrough;
  try {
    return z.fromJSONSchema({ type: "object", ...json }) as z.ZodType<Record<string, unknown>>;
  } catch {
    return passthrough;
  }
}

/** The server's input schema as a tool schema: always an object at the top, as every provider requires. */
export function jsonSchemaFor(json: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!json || typeof json !== "object" || Array.isArray(json)) return { type: "object", properties: {} };
  return { ...json, type: "object", ...(json.properties && typeof json.properties === "object" ? {} : { properties: {} }) };
}

function contentText(result: McpCallToolResult): string {
  const parts = result.content.map((part) => {
    if (part.type === "text" && typeof part.text === "string") return part.text;
    if (part.type === "resource" && part.resource && typeof part.resource === "object") {
      const resource = part.resource as { uri?: string; text?: string };
      return resource.text ?? `[resource ${resource.uri ?? ""}]`;
    }
    const mime = typeof part.mimeType === "string" ? ` ${part.mimeType}` : "";
    return `[${part.type}${mime} content omitted]`;
  });
  const text = parts.join("\n");
  if (result.structuredContent !== undefined && !result.isError) return JSON.stringify(result.structuredContent, null, 2);
  return text;
}

export interface BridgeContext {
  connections: McpConnections;
  entry: McpServerEntry;
}

/** Turn a failure to reach a server into what the model should read. */
export async function unavailable(context: BridgeContext, cause: unknown): Promise<ToolOutput> {
  const { entry, connections } = context;
  if (cause instanceof McpUnavailableError) return { ok: false, text: cause.message };
  if (isAuthFailure(cause)) {
    await connections.reset(entry);
    return { ok: false, text: `auth_expired: ${entry.name} no longer accepts the stored credentials. Tell the user to run \`${loginCommand(entry.name)}\`, then try again.` };
  }
  return { ok: false, text: `The call to ${entry.name} failed: ${cause instanceof Error ? cause.message : String(cause)}` };
}

/** Run something against the live connection, mapping every failure to a result, and redacting what comes back. */
export async function withConnection(
  context: BridgeContext,
  work: (connection: Awaited<ReturnType<McpConnections["connection"]>>["connection"]) => Promise<ToolOutput>,
): Promise<ToolOutput> {
  let secrets: string[] = [];
  try {
    const live = await context.connections.connection(context.entry);
    secrets = live.secrets;
    const output = await work(live.connection);
    return { ok: output.ok, text: redact(output.text, secrets) };
  } catch (cause) {
    const output = await unavailable(context, cause);
    return { ok: false, text: redact(output.text, secrets) };
  }
}

export function bridgeTool(context: BridgeContext, tool: McpToolDef, name: string): LetherTool<Record<string, unknown>> {
  const readOnly = tool.annotations?.readOnlyHint === true;
  const label = readOnly ? "" : " It acts outside the project, so it may ask for approval.";
  return {
    name,
    description: `${tool.description?.trim() || `The ${tool.name} tool`} (MCP server ${context.entry.name}.${label})`,
    // Offered as the server wrote it: a round trip through zod would lose what it cannot express.
    jsonSchema: jsonSchemaFor(tool.inputSchema),
    kind: readOnly ? "read" : "external",
    run: (input) => withConnection(context, async (connection) => {
      const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
      const result = await connection.callTool(tool.name, args);
      const text = contentText(result);
      if (result.isError) return { ok: false, text: text || `${name} returned an error with no message.` };
      return { ok: true, text: text || "(no content)" };
    }),
  };
}

const resourceList = z.object({ cursor: z.string().optional().describe("From nextCursor of an earlier page.") });
const resourceRead = z.object({ uri: z.string().min(1).describe("A uri from the list.") });

/** Read-only tools for a server's resources. */
export function resourceTools(context: BridgeContext, taken: ReadonlySet<string>): LetherTool<any>[] {
  const server = context.entry.name;
  const tools: LetherTool<any>[] = [];
  const list: LetherTool<z.infer<typeof resourceList>> = {
    name: `${server}__list_resources`,
    description: `List the resources (documents, records) the MCP server ${server} offers.`,
    inputSchema: resourceList,
    kind: "read",
    run: (input) => withConnection(context, async (connection) => {
      const page = await connection.listResources(input.cursor);
      const lines = page.resources.map((resource) => `${resource.uri}  ${resource.name}${resource.description ? ` — ${resource.description}` : ""}`);
      return { ok: true, text: [lines.join("\n") || "(no resources)", ...(page.nextCursor ? [`nextCursor: ${page.nextCursor}`] : [])].join("\n") };
    }),
  };
  const read: LetherTool<z.infer<typeof resourceRead>> = {
    name: `${server}__read_resource`,
    description: `Read one resource from the MCP server ${server} by its uri.`,
    inputSchema: resourceRead,
    kind: "read",
    run: (input) => withConnection(context, async (connection) => {
      const result = await connection.readResource(input.uri);
      const text = result.contents.map((content) => ("text" in content ? content.text : `[binary ${content.mimeType ?? "content"}, ${Math.floor((content.blob.length * 3) / 4)} bytes, not shown]`)).join("\n");
      return { ok: true, text: text || "(empty)" };
    }),
  };
  for (const tool of [list, read]) if (!taken.has(tool.name)) tools.push(tool);
  return tools;
}
