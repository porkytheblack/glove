// Finding the terminals in a reply.
//
// A marker is a line of its own, at the very start of the line. A reply comes
// in pieces that end anywhere, so this reads character by character as far as
// the outcome is concerned: however the text is cut up, it finds the same.

import { SOURCE_FORMATS, type SourceFormat } from "./source/index";

const START_MARKERS = new Map<string, SourceFormat>([
  ["<terminal>", "yaml"],
  ...SOURCE_FORMATS.map((format) => [`<terminal format="${format}">`, format] as const),
]);
const STOP_MARKER = "</terminal>";

/** A terminal in a reply. */
export interface WrittenTerminal {
  /** Counted through the replies that belong together, so the same one has the same number each time it is read. */
  readonly number: number;
  readonly format: SourceFormat;
  /** What stands between its markers, so far. */
  readonly source: string;
  /** Its stop marker has come. */
  readonly whole: boolean;
  /** Where it stands in the text of this reply, markers included. */
  readonly start: number;
  readonly end: number;
}

export type MarkerStep =
  | { readonly kind: "text"; readonly text: string }
  /** `began`: its start marker came. `grew`: another line of it did. `ended`: its stop marker did. */
  | { readonly kind: "began" | "grew" | "ended"; readonly terminal: WrittenTerminal };

/** How far the reading has come, to go on from in the reply that finishes this one. */
export interface MarkerState {
  /** The line that isn't finished yet, and how much of it has been given out as text. */
  readonly line: string;
  readonly given: number;
  /** The characters that open the code block we are in. */
  readonly fence?: string;
  readonly terminal?: { readonly number: number; readonly format: SourceFormat; readonly source: string };
  /** Terminals found so far. */
  readonly count: number;
}

export class MarkerScanner {
  private line: string;
  private given: number;
  private fence: string | undefined;
  private count: number;
  private open: WrittenTerminal | undefined;
  /** Where the unfinished line starts in this reply. */
  private lineStart = 0;
  private length = 0;
  /** The terminals of this reply, the last of which may be unfinished. */
  readonly found: WrittenTerminal[] = [];

  constructor(from: MarkerState = { line: "", given: 0, count: 0 }) {
    this.line = from.line;
    this.given = from.given;
    this.fence = from.fence;
    this.count = from.count;
    if (from.terminal) this.found.push(this.open = { ...from.terminal, whole: false, start: 0, end: 0 });
  }

  /** The next piece of the reply. */
  read(chunk: string): MarkerStep[] {
    const steps: MarkerStep[] = [];
    for (let from = 0; from < chunk.length;) {
      const newline = chunk.indexOf("\n", from);
      const to = newline < 0 ? chunk.length : newline + 1;
      this.line += chunk.slice(from, to);
      this.length += to - from;
      from = to;
      steps.push(...newline < 0 ? this.partOfLine() : this.wholeLine());
    }
    return joined(steps);
  }

  /**
   * The reply has ended, and its last line with it. When it was `cutOff`, that
   * line may go on in the next reply, so it is given out only if it can't be
   * the beginning of a marker.
   */
  end(cutOff: boolean): MarkerStep[] {
    if (!this.line) return [];
    if (this.open) return isStop(this.line) || !cutOff ? joined(this.wholeLine()) : [];
    if (cutOff && !startOf(this.line)) return this.partOfLine();
    return joined(this.wholeLine());
  }

  /** What to go on from, once `end` has been called. */
  get state(): MarkerState {
    const { line, given, fence, count, open } = this;
    return {
      line, given, count,
      ...(fence ? { fence } : {}),
      ...(open ? { terminal: { number: open.number, format: open.format, source: open.source } } : {}),
    };
  }

  /** Where the line is that was held back because it could still become a marker. Undefined when nothing was. */
  get held(): { readonly start: number; readonly end: number } | undefined {
    return !this.open && this.given < this.line.length ? { start: this.lineStart, end: this.length } : undefined;
  }

  private partOfLine(): MarkerStep[] {
    if (this.open || (!this.fence && couldStart(this.line))) return [];
    return this.giveLine();
  }

  private wholeLine(): MarkerStep[] {
    const steps = this.open ? this.insideTerminal(this.open) : this.outsideTerminal();
    this.line = "";
    this.given = 0;
    this.lineStart = this.length;
    return steps;
  }

  private insideTerminal(open: WrittenTerminal): MarkerStep[] {
    const whole = isStop(this.line);
    const terminal = { ...open, whole, source: whole ? open.source : open.source + this.line, end: this.length };
    this.found[this.found.length - 1] = terminal;
    this.open = whole ? undefined : terminal;
    return [{ kind: whole ? "ended" : "grew", terminal }];
  }

  private outsideTerminal(): MarkerStep[] {
    const format = this.fence ? undefined : startOf(this.line);
    if (!format) {
      this.fence = fenceAfter(this.line, this.fence);
      return this.giveLine();
    }
    this.open = { number: ++this.count, format, source: "", whole: false, start: this.lineStart, end: this.length };
    this.found.push(this.open);
    return [{ kind: "began", terminal: this.open }];
  }

  private giveLine(): MarkerStep[] {
    const text = this.line.slice(this.given);
    this.given = this.line.length;
    return text ? [{ kind: "text", text }] : [];
  }
}

/** The format a line starts a terminal in, when it is a start marker. */
function startOf(line: string): SourceFormat | undefined {
  return START_MARKERS.get(line.trimEnd());
}

function isStop(line: string): boolean {
  return line.trimEnd() === STOP_MARKER;
}

/** Whether a line that has come this far could still turn out to be a start marker. */
function couldStart(line: string): boolean {
  return line.startsWith("<") && (startOf(line) !== undefined || [...START_MARKERS.keys()].some((marker) => marker.startsWith(line)));
}

/** The code block a line leaves us in: a fence can stand in a quote or a list, and only one like it, at least as long, closes it. */
function fenceAfter(line: string, fence: string | undefined): string | undefined {
  if (fence) {
    const [, marks] = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line) ?? [];
    return marks && marks[0] === fence[0] && marks.length >= fence.length ? undefined : fence;
  }
  const [, marks, info = ""] = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/.exec(line.trimEnd()) ?? [];
  // Backticks after backticks are code inside a line.
  return marks && !(marks[0] === "`" && info.includes("`")) ? marks : undefined;
}

/** Text in a row as one piece. */
function joined(steps: ReadonlyArray<MarkerStep>): MarkerStep[] {
  const result: MarkerStep[] = [];
  for (const step of steps) {
    const last = result.at(-1);
    if (step.kind === "text" && last?.kind === "text") result[result.length - 1] = { kind: "text", text: last.text + step.text };
    // Of a terminal that grew by several lines, only the latest matters.
    else if (step.kind !== "text" && last?.kind === "grew") result[result.length - 1] = step;
    else result.push(step);
  }
  return result;
}
