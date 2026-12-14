/**
 * Text that leaves the process in an event: redacted first, then bounded,
 * so a cut never splits a secret into a part that no longer matches.
 */
import { redactSecrets } from "../workbench/secrets.js";
import { BOUNDS } from "./schema.js";

/** Cut to `max` characters, ending with "…" when cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export type Redactor = (text: string) => string;

/** A function that redacts with `redactSecrets` and the session's own `redact`, then bounds. */
export function makeScrub(extra?: Redactor): (text: unknown, max: number) => string {
  return (value, max) => {
    let text = typeof value === "string" ? value : value === undefined || value === null ? "" : safeJson(value);
    try {
      if (extra) text = extra(text);
    } catch {
      // A redactor must not throw; when it does, the built-in patterns still run.
    }
    return clip(redactSecrets(text), max);
  };
}

/** JSON for a preview, never throwing (cycles, BigInt). */
export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** At most `BOUNDS.list` items, each scrubbed. */
export function scrubList(scrub: (text: unknown, max: number) => string, items: ReadonlyArray<unknown> | undefined, max: number = BOUNDS.line): string[] {
  return (items ?? []).slice(0, BOUNDS.list).map((item) => scrub(item, max));
}

const KEYWORD = /(?:authorization|bearer|secret_?access_?key)/gi;

/**
 * Streams model text without letting a secret through in pieces. Text is
 * released up to the last whitespace, never into a private-key block that
 * has not ended, and never between a header word (authorization, bearer, an
 * AWS secret name) and the value after it; what is released is redacted.
 * `flush` releases the rest at the end of the response.
 */
export class DeltaGuard {
  private pending = "";

  constructor(private readonly redact: (text: string) => string, private readonly hold = 8192) {}

  push(text: string): string {
    this.pending += text;
    let cut = this.safeCut();
    // A very long run with no safe place: release all but a tail long enough to hold any header and value.
    if (cut === 0 && this.pending.length > this.hold) cut = this.pending.length - 512;
    if (cut <= 0) return "";
    const out = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return this.redact(out);
  }

  flush(): string {
    const out = this.pending;
    this.pending = "";
    return out ? this.redact(out) : "";
  }

  private safeCut(): number {
    const text = this.pending;
    let cut = -1;
    for (let i = text.length - 1; i >= 0; i--) {
      if (/\s/.test(text[i]!)) { cut = i + 1; break; }
    }
    if (cut <= 0) return 0;
    const begin = text.lastIndexOf("-----BEGIN");
    if (begin >= 0 && text.indexOf("-----END", begin) < 0) {
      cut = begin;
      while (cut > 0 && !/\s/.test(text[cut - 1]!)) cut--;
    }
    // A header word among the last few words before the cut may have its value after the cut.
    const from = Math.max(0, cut - 120);
    KEYWORD.lastIndex = 0;
    for (const match of text.slice(from, cut).matchAll(KEYWORD)) {
      let at = from + match.index;
      const after = text.slice(at + match[0].length, cut);
      if ((after.match(/\s+/g) ?? []).length > 3) continue;
      // Back to the start of the word: "aws_secret_access_key" is matched whole or not at all.
      while (at > 0 && !/\s/.test(text[at - 1]!)) at--;
      cut = at;
      break;
    }
    return cut;
  }
}
