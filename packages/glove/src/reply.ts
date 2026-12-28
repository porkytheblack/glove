// Reading the agent's reply before anyone else does.
//
// Everything that shows or speaks a reply listens to `text_delta` for itself:
// a voice pipeline says it, a chat draws it, a server forwards it. When part
// of what the agent writes is meant for the host and not for reading, such as
// the description of a screen to open, taking it out has to happen ahead of
// all of them. A reply reader is that place. The agent's own history keeps
// the reply as it was written, with a note of what stands where.

import type { Message, SubscriberEvent, SubscriberEventDataMap } from "./core";
import { defaultEventFormatter } from "./events";

/**
 * A stretch of a reply that isn't for reading, because something else stands
 * in its place. Kept on the saved message, so whoever shows the conversation
 * again can draw that thing where the text was.
 */
export interface ReplyPart {
  /** What stands there: `terminal`. */
  readonly kind: string;
  /** Where the stretch begins and ends in the message's `text`. */
  readonly start: number;
  readonly end: number;
  readonly id?: string;
  /** For a place that can't draw it: {@link replyText} can put the address in the text instead. */
  readonly url?: string;
  /**
   * What the agent is told came of it. Kept here and given once, after the
   * reply (after its tool results, when it made calls), so a turn that stops
   * for a decision and goes on in another process still says it.
   */
  readonly note?: string;
}

/** What a reader makes of a chunk, in order: text people may read, or an event for subscribers. */
export type ReplyOutput = string | ReplyEvent;
export type ReplyEvent = {
  [T in SubscriberEvent["type"]]: { readonly type: T; readonly data: SubscriberEventDataMap[T] };
}[SubscriberEvent["type"]];

export interface ReplyStart {
  /** The model request this reply answers. A request sent again is a new reply with a new id. */
  readonly request_id: string;
  /** The reply before this one was cut off at the output limit, and this one goes on from there. */
  readonly continues: boolean;
}

export interface ReplySettlement {
  readonly parts?: ReadonlyArray<ReplyPart>;
  /** Send the model back in this turn, so it can put right what a part's `note` says was wrong. */
  readonly again?: boolean;
}

/** One reply, as it is read. */
export interface ReplyReading {
  /**
   * The next chunk of text. Returns what subscribers get of it now, which may
   * be nothing: text that could still turn out not to be for reading is held
   * back. Called as the model writes, so it must not wait for anything.
   */
  text(chunk: string): ReadonlyArray<ReplyOutput>;
  /**
   * The reply has ended. Returns what was held back and is ordinary text
   * after all. `cutOff` says it stopped at the output limit, so what is still
   * held may be the first half of something the next reply finishes: leave it
   * out here and look at it again there.
   */
  end(state: { readonly cutOff: boolean }): ReadonlyArray<ReplyOutput>;
  /**
   * The reply counts and is about to be saved. `text` is the whole of it, as
   * the model wrote it. `continued` says it was cut off and the model is
   * being sent back to finish it.
   */
  settle(text: string, state: { readonly continued: boolean }): Promise<ReplySettlement>;
  /** The reply doesn't count: its request is being sent again, or the turn ended without it. */
  drop(reason: "retried" | "failed"): void | Promise<void>;
}

/**
 * Reads each of the agent's replies ahead of every subscriber. It gets only
 * what the agent writes to the person: never its reasoning, a tool result, a
 * subagent's words or a compaction summary.
 */
export interface ReplyReader {
  begin(reply: ReplyStart): ReplyReading;
}

/** Parts in order, without any that lie inside another. */
function inOrder(parts: ReadonlyArray<ReplyPart> | undefined): ReplyPart[] {
  const kept: ReplyPart[] = [];
  for (const part of [...parts ?? []].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = kept.at(-1);
    if (!last || part.start >= last.end) kept.push(part);
  }
  return kept;
}

/** A reply in the order it is read: its text, and between it the parts that something else stands in for. For whoever draws a conversation. */
export function replyPieces(message: Pick<Message, "text" | "reply_parts">): Array<string | ReplyPart> {
  const text = message.text ?? "";
  const pieces: Array<string | ReplyPart> = [];
  let at = 0;
  for (const part of inOrder(message.reply_parts)) {
    pieces.push(text.slice(at, part.start), part);
    at = part.end;
  }
  pieces.push(text.slice(at));
  return pieces.filter((piece) => piece !== "");
}

/**
 * A reply as people read it: its text without the parts that something else
 * stands in for. `replace` puts text where such a part was, such as its link
 * for a place that can't draw it. That never runs into what stands next to it:
 * where they would touch, a line break goes between. Works on a saved message
 * and on the message a request returns.
 */
export function replyText(message: Pick<Message, "text" | "reply_parts">, replace?: (part: ReplyPart) => string | undefined): string {
  let text = "";
  let put = false;
  for (const piece of replyPieces(message)) {
    const own = typeof piece === "string";
    const next = own ? piece : replace?.(piece);
    if (!next) continue;
    if ((put || !own) && text.at(-1)?.trim() && next[0]!.trim()) text += "\n";
    text += next;
    put = !own;
  }
  return text;
}

/** The message a host is handed: only the text people read, with each part marked at the place it left. */
export function readableReply(message: Message): Message {
  const parts = inOrder(message.reply_parts);
  if (!parts.length) return message;
  let removed = 0;
  const marks = parts.map((part) => {
    const at = part.start - removed;
    removed += part.end - part.start;
    return { ...part, start: at, end: at };
  });
  return { ...message, text: replyText(message), reply_parts: marks };
}

/** Replies that came in several messages, as one. */
export function joinReplies(replies: ReadonlyArray<Message>): Pick<Message, "text" | "reply_parts"> {
  let text = "";
  const parts: ReplyPart[] = [];
  for (const reply of replies) {
    for (const part of reply.reply_parts ?? []) parts.push({ ...part, start: part.start + text.length, end: part.end + text.length });
    text += reply.text ?? "";
  }
  return { text, ...(parts.length ? { reply_parts: parts } : {}) };
}

/** What the agent is told about the parts of its reply, as one message. Undefined when there is nothing to say. */
export function replyNotes(replies: ReadonlyArray<Message>): Message | undefined {
  const notes = replies.flatMap((reply) => reply.reply_parts ?? []).filter((part) => part.note);
  if (!notes.length) return undefined;
  const receivedAt = new Date().toISOString();
  return defaultEventFormatter(notes.map((part, index) => ({
    id: `glove-${part.kind}-${part.id ?? index + 1}`,
    source: "glove",
    kind: part.kind,
    content: part.note!,
    receivedAt,
  })), "loop");
}

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

/** The block of thinking at the front of `text`, with the line break after it. Empty when there is none. */
function leadingBlock(text: string): string {
  const open = text.length - text.trimStart().length;
  if (!text.startsWith(THINK_OPEN, open)) return "";
  const close = text.indexOf(THINK_CLOSE, open + THINK_OPEN.length);
  if (close < 0) return text;
  const end = close + THINK_CLOSE.length;
  return text.slice(0, text[end] === "\n" ? end + 1 : end);
}

/**
 * The reasoning at the front of a reply's text. It gets there in two ways: an
 * adapter set to include reasoning puts it there (`reasoning` is what it
 * reported as such), and a model served without a reasoning parser writes a
 * `<think>` block itself.
 */
export function reasoningLead(text: string, reasoning = ""): string {
  const block = `${THINK_OPEN}${reasoning}${THINK_CLOSE}`;
  let lead = "";
  if (reasoning && text.startsWith(block)) lead = text[block.length] === "\n" ? `${block}\n` : block;
  return lead + leadingBlock(text.slice(lead.length));
}

/** Tells a `<think>` block at the front of a streamed reply from the text after it, chunk by chunk. */
export class LeadingThought {
  private held = "";
  private place: "front" | "inside" | "past" = "front";

  /** What of `chunk` is reasoning and what is text, in that order. Either may be empty while it can't be told yet. */
  split(chunk: string): { readonly thought: string; readonly text: string } {
    if (this.place === "past") return { thought: "", text: chunk };
    this.held += chunk;
    if (this.place === "front") {
      const start = this.held.trimStart();
      if (start.length < THINK_OPEN.length && THINK_OPEN.startsWith(start)) return { thought: "", text: "" };
      if (!start.startsWith(THINK_OPEN)) return this.release();
      this.place = "inside";
    }
    const close = this.held.indexOf(THINK_CLOSE);
    // One more character says whether a line break belongs to the block.
    if (close >= 0 && this.held.length > close + THINK_CLOSE.length) {
      const end = close + THINK_CLOSE.length + (this.held[close + THINK_CLOSE.length] === "\n" ? 1 : 0);
      const thought = this.held.slice(0, end);
      const text = this.held.slice(end);
      this.held = "";
      this.place = "past";
      return { thought, text };
    }
    // Pass the thinking on as it comes, short of what could be the start of its end.
    const safe = close >= 0 ? close : Math.max(0, this.held.length - THINK_CLOSE.length);
    const thought = this.held.slice(0, safe);
    this.held = this.held.slice(safe);
    return { thought, text: "" };
  }

  /** The reply has ended: what was still held back. */
  end(): { readonly thought: string; readonly text: string } {
    if (this.place !== "inside") return this.release();
    const thought = this.held;
    this.held = "";
    return { thought, text: "" };
  }

  private release(): { readonly thought: string; readonly text: string } {
    const text = this.held;
    this.held = "";
    this.place = "past";
    return { thought: "", text };
  }
}

/** Give each message of a reply its own parts, from parts placed in all their texts joined. */
export function placeParts(messages: ReadonlyArray<Message>, parts: ReadonlyArray<ReplyPart>): Message[] {
  if (!parts.length) return [...messages];
  let from = 0;
  return messages.map((message) => {
    if (message.sender !== "agent") return message;
    const start = from;
    const end = from += message.text?.length ?? 0;
    const own = parts
      .filter((part) => part.start < end && part.end > start)
      // A part that runs over into the next message is told about and drawn once, where it ends.
      .map(({ note, id, url, ...part }) => ({
        ...part,
        start: Math.max(part.start, start) - start,
        end: Math.min(part.end, end) - start,
        ...(part.end <= end ? { ...(id !== undefined ? { id } : {}), ...(url !== undefined ? { url } : {}), ...(note !== undefined ? { note } : {}) } : {}),
      }));
    return own.length ? { ...message, reply_parts: own } : message;
  });
}

/** Several readers as one: each reads what the ones before it left. */
class ReadingChain implements ReplyReading {
  constructor(private readonly readings: ReadonlyArray<ReplyReading>) {}

  text(chunk: string): ReadonlyArray<ReplyOutput> {
    return this.pass([chunk], 0);
  }

  end(state: { readonly cutOff: boolean }): ReadonlyArray<ReplyOutput> {
    const outputs: ReplyOutput[] = [];
    this.readings.forEach((reading, index) => outputs.push(...this.pass(reading.end(state), index + 1)));
    return outputs;
  }

  private pass(outputs: ReadonlyArray<ReplyOutput>, from: number): ReadonlyArray<ReplyOutput> {
    let current = outputs;
    for (const reading of this.readings.slice(from)) {
      current = current.flatMap((output) => typeof output === "string" ? reading.text(output) : [output]);
    }
    return current;
  }

  async settle(text: string, state: { readonly continued: boolean }): Promise<ReplySettlement> {
    let parts: ReplyPart[] = [];
    let again = false;
    for (const reading of this.readings) {
      const settled = await reading.settle(replyText({ text, reply_parts: parts }), state);
      again ||= settled.again === true;
      const taken = inOrder(parts);
      parts = [...parts, ...(settled.parts ?? []).map((part) => ({
        ...part,
        start: placeInWhole(part.start, taken, "after"),
        end: placeInWhole(part.end, taken, "before"),
      }))];
    }
    return { parts, again };
  }

  async drop(reason: "retried" | "failed"): Promise<void> {
    for (const reading of this.readings) await reading.drop(reason);
  }
}

/** Where a place in the text left over by `taken` is in the whole text. */
function placeInWhole(at: number, taken: ReadonlyArray<ReplyPart>, side: "before" | "after"): number {
  let place = at;
  for (const part of taken) {
    if (part.start < place || (part.start === place && side === "after")) place += part.end - part.start;
    else break;
  }
  return place;
}

/** Start reading a reply with every reader. Undefined when there are none. */
export function readReply(readers: Iterable<ReplyReader>, reply: ReplyStart): ReplyReading | undefined {
  const readings = [...readers].map((reader) => reader.begin(reply));
  return readings.length > 1 ? new ReadingChain(readings) : readings[0];
}
