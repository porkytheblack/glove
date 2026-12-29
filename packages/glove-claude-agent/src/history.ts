import { createHash } from "node:crypto";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ContentPart, Message, ToolResultData } from "glove-core/core";

type Blocks = Exclude<SDKUserMessage["message"]["content"], string>;
export type Block = Blocks[number];

/** What Glove saves. Runtime context and reminders are only in the request. */
export function savedMessages(messages: ReadonlyArray<Message>): Message[] {
  return messages.filter((message) => !message.transient);
}

/**
 * A fingerprint of saved messages, to tell whether a Claude session still
 * matches Glove's history. Object keys are sorted, because a store may return
 * a call's input with its keys in another order. A result that has a summary
 * counts as that, because Glove can send it in place of the data.
 */
export function fingerprint(messages: ReadonlyArray<Message>): string {
  const hash = createHash("sha256");
  for (const message of messages) {
    hash.update(JSON.stringify(sorted([
      message.sender,
      message.text,
      (message.content ?? []).map((part) => [part.type, part.text ?? null, part.source?.url ?? part.source?.data ?? null]),
      (message.tool_calls ?? []).map((call) => [call.tool_name, call.input_args ?? null]),
      (message.tool_results ?? []).map(({ tool_name, result }) => [tool_name, result.status, result.message ?? null, result.summary ?? result.data ?? null]),
    ])));
  }
  return hash.digest("hex");
}

function sorted(value: unknown): unknown {
  // As a store that keeps JSON gives it back: a date is its text.
  if (typeof (value as { toJSON?: unknown } | null)?.toJSON === "function") return sorted(JSON.parse(JSON.stringify(value)));
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, sorted(item)]));
}

/** What the model reads of a tool result. `renderData` is for the app only. */
export function resultText({ status, data, message }: ToolResultData): string {
  const text = data == null ? "" : typeof data === "string" ? data : JSON.stringify(data);
  if (status === "success") return text;
  return `Error: ${message ?? "Unknown error"}\n${text}`.trim();
}

function partBlock(part: ContentPart): Block | undefined {
  if (part.type === "text") return part.text ? { type: "text", text: part.text } : undefined;
  if (part.type === "video") return { type: "text", text: `[Video attachment: ${part.source?.media_type ?? "video"}]` };
  if (!part.source) return undefined;
  const source = part.source.type === "url"
    ? { type: "url", url: part.source.url }
    : { type: "base64", media_type: part.source.media_type, data: part.source.data };
  return { type: part.type, source } as Block;
}

/** Messages as the content of one user message. */
export function messageBlocks(messages: ReadonlyArray<Message>): Block[] {
  return messages.flatMap((message): Block[] => {
    if (message.tool_results?.length) {
      return message.tool_results.map(({ tool_name, result }) => ({ type: "text", text: `[${tool_name} returned] ${resultText(result)}` }));
    }
    const blocks = message.content?.length
      ? message.content.flatMap((part) => partBlock(part) ?? [])
      : message.text.trim() ? [{ type: "text" as const, text: message.text }] : [];
    for (const call of message.tool_calls ?? []) {
      blocks.push({ type: "text", text: `[called ${call.tool_name}] ${JSON.stringify(call.input_args ?? {})}` });
    }
    return blocks;
  });
}

const OPEN = "<conversation_so_far>";
const CLOSE = "</conversation_so_far>";

/**
 * A whole conversation for a session that hasn't seen any of it: everything up
 * to the agent's last message as a transcript, then what is waiting for a reply.
 */
export function transcriptBlocks(messages: ReadonlyArray<Message>): Block[] {
  let end = messages.length;
  while (end > 0 && messages[end - 1].sender !== "agent") end--;
  // A step's results belong with the calls they answer.
  while (messages[end]?.tool_results?.length) end++;
  if (end === 0) return messageBlocks(messages);
  const history = messages.slice(0, end).flatMap((message): Block[] => {
    const [first, ...rest] = messageBlocks([message]);
    if (!first) return [];
    const who = message.tool_results?.length ? "tool" : message.sender;
    return first.type === "text" ? [{ ...first, text: `${who}: ${first.text}` }, ...rest] : [{ type: "text", text: `${who}:` }, first, ...rest];
  }).map((block): Block => block.type === "text"
    // Nothing said in the conversation can close the transcript early.
    ? { ...block, text: block.text.replaceAll(CLOSE, "<\\/conversation_so_far>") }
    : block);
  const waiting = messageBlocks(messages.slice(end));
  return [
    { type: "text", text: OPEN },
    ...history,
    { type: "text", text: CLOSE },
    ...(waiting.length ? waiting : [{ type: "text" as const, text: "Continue from where the conversation stopped." }]),
  ];
}
