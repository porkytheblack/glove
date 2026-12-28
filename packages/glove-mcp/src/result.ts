import type { ToolResultData } from "glove-core/core";
import type { McpCallToolResult } from "./connect";

type Part = McpCallToolResult["content"][number];

/**
 * What an agent hears of a call to a server's tool. The model reads the
 * structured result when there is one, and all parts of the content otherwise.
 * `renderData` holds the whole content, for a renderer.
 */
export function mcpToolResult(name: string, { content, structuredContent, isError, metadata }: McpCallToolResult): ToolResultData {
  const parts = content.map(readable).join("\n");
  if (isError) return { status: "error", message: parts || `MCP tool ${name} returned an error`, data: null, renderData: content };
  const text = structuredContent !== undefined ? JSON.stringify(structuredContent) : parts || JSON.stringify(content);
  const records = recordsOf(structuredContent);
  return {
    status: "success",
    data: metadata ? `${text}\n\nMCP vendor metadata: ${JSON.stringify(metadata)}` : text,
    renderData: content,
    ...(records ? { records } : {}),
  };
}

/**
 * One part, as a model reads it. The bytes of a picture, a sound or a file say
 * nothing as text, and would fill its context. It hears that they are there.
 */
function readable(part: Part): string {
  const { type, text, data, mimeType } = part;
  if (type === "text" && typeof text === "string") return text;
  if ((type === "image" || type === "audio") && typeof data === "string") return unreadable(type, mimeType, data);
  const file = type === "resource" ? part.resource as { uri?: unknown; mimeType?: unknown; text?: unknown; blob?: unknown } | undefined : undefined;
  if (typeof file?.text === "string") return `${String(file.uri)}:\n${file.text}`;
  if (typeof file?.blob === "string") return unreadable(String(file.uri), file.mimeType, file.blob);
  return JSON.stringify(part);
}

function unreadable(what: string, mimeType: unknown, base64: string): string {
  const bytes = Math.floor(base64.replace(/=+$/, "").length * 3 / 4);
  const size = bytes < 1024 ? `${bytes} bytes` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `[${[what, ...(typeof mimeType === "string" ? [mimeType] : []), size].join(", ")}: this can't be read as text]`;
}

type Records = NonNullable<ToolResultData["records"]>;
const ACTIONS = new Set(["created", "read", "updated", "deleted"]);

/**
 * The records a server says a call touched, from `structuredContent.records`:
 * `[{ app?, id, action? }]`. A record reported as created is claimed for the
 * acting instance when the host keeps record owners. Malformed entries are
 * dropped, never guessed at.
 */
function recordsOf(structured: unknown): Records | undefined {
  if (!structured || typeof structured !== "object") return undefined;
  const list = (structured as { records?: unknown }).records;
  if (!Array.isArray(list)) return undefined;
  const records: Records[number][] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const { app, id, action } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id === "") continue;
    if (app !== undefined && typeof app !== "string") continue;
    if (action !== undefined && !(typeof action === "string" && ACTIONS.has(action))) continue;
    records.push({
      id,
      ...(typeof app === "string" ? { app } : {}),
      ...(action !== undefined ? { action: action as "created" | "read" | "updated" | "deleted" } : {}),
    });
  }
  return records.length ? records : undefined;
}
