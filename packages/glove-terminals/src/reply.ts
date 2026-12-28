// Terminals inside the agent's own reply.
//
// Their descriptions are taken out before anyone reads or hears the reply. A
// draft is drawn while one is being written, and it opens once the reply
// counts: a model request that fails and is sent again leaves nothing behind.

import type { NotifySubscribersFunction } from "glove-core";
import type { ReplyEvent, ReplyOutput, ReplyPart, ReplyReader, ReplyReading, ReplySettlement, ReplyStart } from "glove-core/reply";
import { drawDraft, type DraftOptions } from "./draft";
import type { TerminalOpened } from "./host";
import { MarkerScanner, type MarkerState, type MarkerStep, type WrittenTerminal } from "./markers";
import { CUT_OFF_NOTE, faultNote, openedNote, refusedNote } from "./note";
import type { TerminalSource } from "./read";

/** A draft is drawn at most this often, */
const DRAW_EVERY_MS = 150;
/** and never takes more than this share of the time: a long description takes longer to read each time it grows. */
const DRAW_SHARE = 0.1;

export interface TerminalReplyReaderOptions extends DraftOptions {
  readonly open: (source: TerminalSource) => Promise<TerminalOpened>;
  readonly notify: NotifySubscribersFunction;
  /** Told of an `open` that failed for a reason the agent can't help. */
  readonly failed?: (error: unknown, doing: string) => void;
}

/** Reads the agent's replies for terminals. One for each agent. */
export function terminalReplyReader(options: TerminalReplyReaderOptions): ReplyReader {
  // Kept until the reply that goes on from it counts, which may take several tries.
  let unfinished: Unfinished | undefined;
  return {
    begin(start) {
      if (!start.continues) unfinished = undefined;
      return new TerminalReading(start, options, unfinished, (state) => { unfinished = state; });
    },
  };
}

/** Where a reply that was cut off stopped, and the draft it was in the middle of. */
interface Unfinished {
  readonly state: MarkerState;
  readonly draft?: string;
}

class TerminalReading implements ReplyReading {
  private readonly scanner: MarkerScanner;
  private cutOff = false;
  /** Drafts that subscribers have been shown, by the number of their terminal. */
  private readonly drawn = new Map<number, string>();
  private nextDraw = 0;

  constructor(
    private readonly start: ReplyStart,
    private readonly options: TerminalReplyReaderOptions,
    private readonly from: Unfinished | undefined,
    private readonly keep: (unfinished: Unfinished | undefined) => void,
  ) {
    this.scanner = new MarkerScanner(from?.state);
    if (from?.draft) this.drawn.set(from.state.terminal!.number, from.draft);
  }

  text(chunk: string): ReadonlyArray<ReplyOutput> {
    return this.outputs(this.scanner.read(chunk));
  }

  end({ cutOff }: { readonly cutOff: boolean }): ReadonlyArray<ReplyOutput> {
    this.cutOff = cutOff;
    return this.outputs(this.scanner.end(cutOff));
  }

  async settle(text: string, { continued }: { readonly continued: boolean }): Promise<ReplySettlement> {
    // What is saved is what counts, so it is read once more, whatever was streamed of it.
    const scanner = new MarkerScanner(this.from?.state);
    scanner.read(text);
    scanner.end(this.cutOff);
    const { state } = scanner;
    const draft = state.terminal && this.drawn.get(state.terminal.number);
    this.keep(continued ? { state, ...(draft ? { draft } : {}) } : undefined);

    const parts: ReplyPart[] = [];
    let again = false;
    for (const terminal of scanner.found) {
      // One without its end takes everything that follows, the unfinished line too.
      const place = { kind: "terminal", start: terminal.start, end: terminal.whole ? terminal.end : text.length };
      if (!terminal.whole) {
        parts.push(continued ? place : { ...place, note: CUT_OFF_NOTE });
        // Sent back at the output limit, it would only be cut off again.
        if (!continued) { await this.dropped(terminal.number, "cut_off"); again ||= !this.cutOff; }
        continue;
      }
      const { note, id, url } = await this.opened(terminal);
      parts.push({ ...place, note, ...(id ? { id, url } : {}) });
      again ||= id === undefined;
    }
    // It was never shown, so it isn't part of what people read.
    if (scanner.held) parts.push({ kind: "terminal", ...scanner.held });
    for (const number of [...this.drawn.keys()]) if (!scanner.found.some((one) => one.number === number)) await this.dropped(number, "cut_off");
    return { parts, again };
  }

  async drop(reason: "retried" | "failed"): Promise<void> {
    if (reason === "failed") this.keep(undefined);
    for (const number of [...this.drawn.keys()]) await this.dropped(number, reason === "retried" ? "retried" : "cut_off");
  }

  private async opened(terminal: WrittenTerminal): Promise<{ note: string; id?: string; url?: string }> {
    const draft = this.drawn.get(terminal.number);
    this.drawn.delete(terminal.number);
    const refused = async (message: string) => {
      if (draft) await this.options.notify("terminal_dropped", { draft, reason: "refused", message });
    };
    let reply: TerminalOpened;
    try {
      reply = await this.options.open({ text: terminal.source, format: terminal.format });
    } catch (error) {
      this.options.failed?.(error, "opening a terminal from a reply");
      const note = faultNote(error);
      await refused(note);
      return { note };
    }
    if (!reply.ok) {
      const note = refusedNote(reply, true);
      await refused(note);
      return { note };
    }
    await this.options.notify("terminal_opened", { id: reply.terminal.id, url: reply.url, ...(draft ? { draft } : {}) });
    return { note: openedNote(reply), id: reply.terminal.id, url: reply.url };
  }

  private async dropped(number: number, reason: "cut_off" | "retried"): Promise<void> {
    const draft = this.drawn.get(number);
    if (!draft) return;
    this.drawn.delete(number);
    await this.options.notify("terminal_dropped", { draft, reason });
  }

  private outputs(steps: ReadonlyArray<MarkerStep>): ReplyOutput[] {
    return steps.flatMap((step): ReplyOutput[] => step.kind === "text" ? [step.text] : this.draw(step.terminal, step.kind));
  }

  /** The draft as it now looks. Always at its start and at its end, and in between no more often than it is worth. */
  private draw(terminal: WrittenTerminal, kind: "began" | "grew" | "ended"): ReplyEvent[] {
    const began = performance.now();
    if (kind === "grew" && this.drawn.has(terminal.number) && began < this.nextDraw) return [];
    const document = kind === "began" ? { title: "" } : drawDraft(terminal.source, terminal.format, this.options);
    const took = performance.now() - began;
    this.nextDraw = began + took + Math.max(DRAW_EVERY_MS, took / DRAW_SHARE);
    if (!document) return [];
    const draft = this.drawn.get(terminal.number) ?? `${this.start.request_id}:${terminal.number}`;
    this.drawn.set(terminal.number, draft);
    return [{ type: "terminal_draft", data: { draft, document } }];
  }
}
