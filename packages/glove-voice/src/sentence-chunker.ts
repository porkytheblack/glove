/**
 * Splits text into sentence-sized chunks for streaming TTS. Sending sentence
 * by sentence means the voice starts ~400ms after the first one, rather than
 * waiting for the full response.
 *
 * A sentence ends at a stop with a space after it. A stop alone says nothing:
 * the next token may turn "3." into "3.50" and "glove." into "glove.dev". An
 * abbreviation doesn't end one, unless a paragraph ends with it.
 */

/** One or more stops, whatever closes with them, and the space after. */
const STOP = /([.?!]+)["'”’)\]]*\s+/g;

/** An empty line. */
const PARAGRAPH = /\n\s*\n/;

/** Words that are written with a period and go on: "Dr. Smith". */
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "approx"]);

/** Whether the period after `before` belongs to its last word, not to the sentence. */
function isAbbreviated(before: string): boolean {
  // "1. Open the door": the number of a list item.
  if (/^\s*\d+$/.test(before)) return true;
  const word = /[\p{L}\p{N}.]+$/u.exec(before)?.[0] ?? "";
  // An initial, or "e.g", "p.m", "U.S", "Ph.D".
  if (/^\p{L}{1,2}(\.\p{L}{1,2})+$/u.test(word) || /^\p{L}$/u.test(word)) return true;
  return ABBREVIATIONS.has(word.toLowerCase());
}

/** Where the first complete sentence of `text` ends, the space after it included; -1 if none is complete. */
function sentenceEnd(text: string): number {
  for (const match of text.matchAll(STOP)) {
    if (match[1] === "." && !PARAGRAPH.test(match[0]) && isAbbreviated(text.slice(0, match.index))) continue;
    return match.index + match[0].length;
  }
  return -1;
}

export function* splitSentences(text: string): Generator<string> {
  let rest = text;
  while (rest) {
    const end = sentenceEnd(rest);
    const sentence = (end < 0 ? rest : rest.slice(0, end)).trim();
    if (sentence) yield sentence + " ";
    rest = end < 0 ? "" : rest.slice(end);
  }
}

/**
 * Accumulates streaming tokens and emits complete sentences as they form, so
 * speech starts on the first ~30 tokens instead of waiting for the full
 * response. The last sentence has no space after it: `flush()` returns it.
 *
 *   const buffer = new SentenceBuffer();
 *   for await (const token of tokens) {
 *     for (const sentence of buffer.push(token)) tts.sendText(sentence);
 *   }
 *   const remainder = buffer.flush();
 *   if (remainder) tts.sendText(remainder);
 */
export class SentenceBuffer {
  private buffer = "";

  /**
   * Push a token. Returns any newly completed sentences.
   */
  push(token: string): string[] {
    this.buffer += token;
    const complete: string[] = [];
    for (let end = sentenceEnd(this.buffer); end >= 0; end = sentenceEnd(this.buffer)) {
      complete.push(this.buffer.slice(0, end));
      this.buffer = this.buffer.slice(end);
    }
    return complete;
  }

  /** Flush whatever's left at end of stream */
  flush(): string {
    const remainder = this.buffer.trim();
    this.buffer = "";
    return remainder;
  }

  reset(): void {
    this.buffer = "";
  }
}
