/**
 * Tool calls a model wrote as text.
 *
 * Some models (MiMo, and Qwen-style models behind OpenAI-compatible servers)
 * have a native tool-call syntax that the server parses into `tool_calls`.
 * When the server doesn't (the model calls a tool that wasn't offered, or
 * slips into its own format mid-reply), the call arrives as plain text:
 *
 *   <tool_call>
 *   <function=bash>
 *   <parameter=command>
 *   npm test
 *   </parameter>
 *   </function>
 *   </tool_call>
 *
 * Left as text, nothing runs, yet the model reads its own reply back as if
 * the call happened and goes on to describe results it never got. Recovered,
 * the call runs like any other: an offered tool does its work, and an
 * unknown one gets core's "No tool called … exists" error, which the model
 * can correct from.
 */

/** The opening tag a written-out call starts with. */
export const TEXT_TOOL_CALL_OPEN = "<tool_call>";

export interface TextToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** What the adapter knows about the tools it offered: a name and its JSON Schema parameters. */
export interface OfferedTool {
  readonly name: string;
  readonly parameters?: unknown;
}

const BLOCK = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;
const FUNCTION = /<function=([^>\s]+)>([\s\S]*?)<\/function>/;
const PARAMETER = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/g;

/** The schema type of one parameter, when the tool declared it. */
function declaredType(tool: OfferedTool | undefined, key: string): string | undefined {
  const schema = tool?.parameters as { properties?: Record<string, { type?: unknown }> } | undefined;
  const type = schema?.properties?.[key]?.type;
  return typeof type === "string" ? type : undefined;
}

/** A written-out value as its declared type: the syntax makes every value text. */
function coerce(raw: string, type: string | undefined): unknown {
  // The format puts each value on its own lines; those breaks are not part of it.
  const value = raw.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  const json = (): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  switch (type) {
    case "number":
    case "integer": {
      const number = Number(value.trim());
      return value.trim() !== "" && Number.isFinite(number) ? number : value;
    }
    case "boolean":
      return value.trim() === "true" ? true : value.trim() === "false" ? false : value;
    case "object":
    case "array":
      return json();
    case undefined: {
      // Undeclared: structured values stay structured, the rest is text.
      const trimmed = value.trim();
      return trimmed.startsWith("{") || trimmed.startsWith("[") ? json() : value;
    }
    default:
      return value;
  }
}

/** One block's call: the XML-style syntax, or the JSON one (`{"name": …, "arguments": {…}}`). */
function parseBlock(body: string, tools: ReadonlyArray<OfferedTool>): TextToolCall | undefined {
  const xml = FUNCTION.exec(body);
  if (xml) {
    const name = xml[1]!;
    const tool = tools.find((candidate) => candidate.name === name);
    const args: Record<string, unknown> = {};
    for (const [, key, raw] of xml[2]!.matchAll(PARAMETER)) args[key!] = coerce(raw!, declaredType(tool, key!));
    return { name, args };
  }
  try {
    const parsed = JSON.parse(body.trim()) as { name?: unknown; arguments?: unknown; parameters?: unknown };
    if (typeof parsed.name !== "string" || !parsed.name) return undefined;
    let args = parsed.arguments ?? parsed.parameters ?? {};
    if (typeof args === "string") args = JSON.parse(args);
    return args && typeof args === "object" && !Array.isArray(args) ? { name: parsed.name, args: args as Record<string, unknown> } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The calls written out in `text`, and the reply's text without them. Only
 * complete calls are taken: a block cut off before its function closed is
 * left in the text, because running a truncated command is worse than running
 * none. The text keeps only what came before the first call: anything after
 * it narrates a result the model has not seen yet.
 */
export function recoverTextToolCalls(
  text: string,
  tools: ReadonlyArray<OfferedTool> = [],
): { text: string; calls: TextToolCall[] } {
  if (!text.includes(TEXT_TOOL_CALL_OPEN)) return { text, calls: [] };
  const calls: TextToolCall[] = [];
  let first: number | undefined;
  for (const match of text.matchAll(BLOCK)) {
    const [block, body] = match as unknown as [string, string];
    const complete = block.endsWith("</tool_call>") || body.includes("</function>");
    const call = complete ? parseBlock(body, tools) : undefined;
    if (!call) continue;
    calls.push(call);
    first ??= match.index;
  }
  return first === undefined ? { text, calls } : { text: text.slice(0, first).trimEnd(), calls };
}

/**
 * How much of streamed text can be shown now: everything before a written-out
 * call, holding back a tail that may be the start of one ("<tool_" so far).
 */
export function visibleTextEnd(text: string): number {
  const open = text.indexOf(TEXT_TOOL_CALL_OPEN);
  if (open >= 0) return open;
  for (let keep = Math.min(TEXT_TOOL_CALL_OPEN.length - 1, text.length); keep > 0; keep--) {
    if (TEXT_TOOL_CALL_OPEN.startsWith(text.slice(text.length - keep))) return text.length - keep;
  }
  return text.length;
}
