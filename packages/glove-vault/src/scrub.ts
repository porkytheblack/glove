// Taking a value back out of a result. A site may repeat what it was sent, in
// an error page, a header or an echo, so whatever leaves the executor is
// searched for every value the call used, as it is and in the ways software
// commonly rewrites text: escaped, packed as base64 or hex, or read with the
// wrong character set. What is found is swapped for the item's label.
//
// This finds copies and common encodings. A server that shows a value in some
// other form, such as backwards, or shows a part of it, gets past it.

import { fromUtf8, utf8 } from "./bytes.js";
import { isPlainObject } from "./canonical.js";

export interface UsedValue {
  readonly value: Uint8Array;
  /** What stands in its place, such as `‹Airline password›`. */
  readonly placeholder: string;
  /** The username it goes with, for a server that repeats a `Basic` sign-in. */
  readonly username?: string;
}

/** Values shorter than this are never swapped: a label in place of every `123` would tell the agent the value. */
export const SHORTEST_TO_SWAP = 6;

/** Spaces around a value and between digits don't count: a site leaves them out, and shows the rest. */
export function isShort(value: Uint8Array): boolean {
  const text = fromUtf8(value).normalize("NFC").trim();
  const digits = text.replace(/[\s-]/g, "");
  return [...(/^\d+$/.test(digits) ? digits : text)].length < SHORTEST_TO_SWAP;
}

/** Text to look for, letter by letter. */
interface Needle {
  readonly letters: ReadonlyArray<string>;
  /** Which letters count as the same: `base64` joins its two alphabets, `hex` its two cases. */
  readonly alphabet: "exact" | "hex" | "base64";
  /** Characters that may stand between two letters, such as the dashes in a card number. */
  readonly between: string;
  readonly placeholder: string;
  /** Neighbours that hold a few bits of the value too, and go with it. */
  readonly spill: { readonly before: boolean; readonly after: boolean };
}

const NO_SPILL = { before: false, after: false };
/** A base64 letter in an address, such as `%2B`. */
const LONGEST_SPILL = 3;
/** Every way of writing a letter differently starts with one of these. */
const ESCAPES = "%\\&+";
/** How many letters deep an escape can be escaped again. More than that is not something software does by itself. */
const DEEPEST_ESCAPE = 4;

/** A value as text, which lasts longer than its bytes: those are overwritten when the call ends. */
interface KnownValue extends Omit<UsedValue, "value"> {
  readonly text: string;
}

export class Scrubber {
  private readonly known: ReadonlyArray<KnownValue>;
  /** The needles by the letters they can start with. Nearly every place in a text starts none, and is passed over at once. */
  private readonly byFirst = new Map<string, Needle[]>();

  constructor(used: ReadonlyArray<UsedValue> | { readonly known: ReadonlyArray<KnownValue>; readonly charset: string }) {
    this.known = "known" in used ? used.known : used.map(({ value, ...rest }) => ({ ...rest, text: fromUtf8(value) }));
    for (const needle of this.known.flatMap((value) => needlesFor(value, "known" in used ? used.charset : undefined))) {
      for (const letter of firstLetters(needle)) this.byFirst.set(letter, [...this.byFirst.get(letter) ?? [], needle]);
    }
  }

  /** The same search in a text that was read as `charset`. A site that repeats the bytes it was sent shows other letters there. */
  readAs(charset: string): Scrubber {
    return new Scrubber({ known: this.known, charset });
  }

  /**
   * The text with every trace of the values swapped for their labels, and at
   * most `most` letters of that. With `until`, what follows that place is only
   * read to recognise a value that reaches over it.
   */
  text(text: string, until = text.length, most = Infinity): string {
    let clean = "";
    let kept = 0;
    // A little past both ends, because a value that starts there takes the letter before it along.
    const last = Math.min(text.length, until + LONGEST_SPILL);
    for (let at = 0; at < last && clean.length + at - kept < most + LONGEST_SPILL; at++) {
      const match = this.matchAt(text, at);
      if (!match) continue;
      const from = Math.max(kept, match.needle.spill.before ? spillBefore(text, at) : at);
      clean += text.slice(kept, from) + match.needle.placeholder;
      kept = spillAfter(text, match.end, match.needle);
      at = kept - 1;
    }
    return (clean + text.slice(kept, Math.max(kept, until))).slice(0, most);
  }

  /** Any JSON value, cleaned: its texts, its names, and numbers that spell a value. */
  json(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (typeof value === "number") return this.has(String(value)) ? this.text(String(value)) : value;
    if (Array.isArray(value)) return value.map((entry) => this.json(entry));
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [this.text(name), this.json(entry)]));
    return value;
  }

  /** Whether any trace of the values is in the text. */
  has(text: string): boolean {
    for (let at = 0; at < text.length; at++) if (this.matchAt(text, at)) return true;
    return false;
  }

  /** The longest match that starts here, so a value inside a longer value doesn't leave the rest of it behind. */
  private matchAt(text: string, at: number): { needle: Needle; end: number } | undefined {
    let best: { needle: Needle; end: number } | undefined;
    for (const letter of lettersAt(text, at)) {
      for (const needle of this.byFirst.get(letter) ?? []) {
        const end = matchEnd(text, at, needle);
        if (end > (best?.end ?? at)) best = { needle, end };
      }
    }
    return best;
  }
}

/** The letters that a needle can start with, before any of them is escaped. */
function firstLetters({ alphabet, letters }: Needle): ReadonlyArray<string> {
  const first = letters[0]!;
  return [...new Set([first, first.toLowerCase(), first.toUpperCase(), "-", "_", " "])].filter((letter) => sameLetter(alphabet, first, letter));
}

/** The letters the text can mean at this place, each once. */
function lettersAt(text: string, at: number): Iterable<string> {
  const letter = String.fromCodePoint(text.codePointAt(at)!);
  return ESCAPES.includes(letter) ? new Set(readLetters(text, at).map((read) => read.letter)) : [letter];
}

/** The end of the longest match of a needle that starts at `start`, or -1. */
function matchEnd(text: string, start: number, needle: Needle): number {
  let ends: ReadonlyArray<number> = [start];
  for (const [index, letter] of needle.letters.entries()) {
    const next = new Set<number>();
    for (const end of ends) {
      for (const from of index && needle.between ? afterSeparators(text, end, needle.between) : [end]) {
        for (const read of readLetters(text, from)) if (sameLetter(needle.alphabet, letter, read.letter)) next.add(read.end);
      }
    }
    if (!next.size) return -1;
    ends = [...next];
  }
  return Math.max(...ends);
}

/** This place, and the places after one or two separators. A line break in base64 is two characters. */
function afterSeparators(text: string, at: number, between: string): ReadonlyArray<number> {
  const places = [at];
  for (let count = 0; count < 2; count++) {
    const last = places[places.length - 1]!;
    const next = readLetters(text, last).find((read) => between.includes(read.letter));
    if (!next) break;
    places.push(next.end);
  }
  return places;
}

function sameLetter(alphabet: Needle["alphabet"], wanted: string, found: string): boolean {
  if (wanted === found) return true;
  if (alphabet === "hex") return wanted.toLowerCase() === found.toLowerCase();
  // Reading a form turns `+` into a space, and it is still the same base64.
  if (alphabet === "base64") return (wanted === "+" && (found === "-" || found === " ")) || (wanted === "/" && found === "_");
  return false;
}

// ─── Reading one letter, however it is written ────────────────────────────────

interface ReadLetter {
  readonly letter: string;
  readonly end: number;
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = { '"': '"', "'": "'", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
/** The names HTML has for the characters from U+00A0 to U+00FF, in their order. Some programs write every such letter this way. */
const LATIN_ENTITIES = `nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot
  cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc
  Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring
  aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml
  yacute thorn yuml`.split(/\s+/);
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
  ...LATIN_ENTITIES.map((name, at): [string, string] => [name, String.fromCharCode(0xa0 + at)]),
]);

/** Every letter the text can mean at this place: itself, and what an escape that starts here stands for. */
function readLetters(text: string, at: number): ReadonlyArray<ReadLetter> {
  if (at >= text.length) return [];
  const letter = String.fromCodePoint(text.codePointAt(at)!);
  const plain = { letter, end: at + letter.length };
  switch (letter) {
    case "%": return [plain, ...readPercent(text, at)];
    case "\\": return [plain, ...readBackslash(text, at)];
    case "&": return [plain, ...readEntity(text, at)];
    case "+": return [plain, { letter: " ", end: at + 1 }];
    default: return [plain];
  }
}

/** `%XX`, also escaped again as `%25XX`, joined into whole characters, or read as one byte for each letter. */
function readPercent(text: string, at: number): ReadonlyArray<ReadLetter> {
  const found: ReadLetter[] = [];
  for (let again = 0; again <= DEEPEST_ESCAPE; again++) {
    const mark = `%${"25".repeat(again)}`;
    if (!text.startsWith(mark, at)) break;
    const bytes: number[] = [];
    let end = at;
    while (bytes.length < 4 && text.startsWith(mark, end)) {
      const pair = text.slice(end + mark.length, end + mark.length + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(pair)) break;
      bytes.push(Number.parseInt(pair, 16));
      end += mark.length + 2;
      if (bytes.length === 1 && bytes[0]! >= 0x80) found.push({ letter: String.fromCharCode(bytes[0]!), end });
      const letter = wholeLetter(bytes);
      if (letter === undefined) continue;
      found.push({ letter, end });
      break;
    }
  }
  return found;
}

function wholeLetter(bytes: ReadonlyArray<number>): string | undefined {
  const length = bytes[0]! < 0x80 ? 1 : bytes[0]! < 0xe0 ? 2 : bytes[0]! < 0xf0 ? 3 : 4;
  if (bytes.length !== length) return undefined;
  try {
    return fromUtf8(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

/** The escapes of JSON and JavaScript, with their backslash doubled as often as texts inside texts do it. */
function readBackslash(text: string, at: number): ReadonlyArray<ReadLetter> {
  let run = 1;
  while (run < 2 ** DEEPEST_ESCAPE && text[at + run] === "\\") run++;
  const found: ReadLetter[] = [];
  for (let count = 2; count <= run; count *= 2) found.push({ letter: "\\", end: at + count });
  const after = at + run;
  const next = text[after];
  if (next === undefined) return found;
  if (Object.hasOwn(SHORT_ESCAPES, next)) found.push({ letter: SHORT_ESCAPES[next]!, end: after + 1 });
  const code = /^(?:u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|x([0-9a-fA-F]{2}))/.exec(text.slice(after, after + 9));
  if (!code) return found;
  const unit = Number.parseInt((code[1] ?? code[2] ?? code[3])!, 16);
  const end = after + code[0].length;
  if (unit >= 0xd800 && unit < 0xdc00) {
    // Half of a character that needs two: the other half follows in the same form.
    const low = /^\\{1,16}u([dD][c-fC-F][0-9a-fA-F]{2})/.exec(text.slice(end, end + 22));
    if (low) found.push({ letter: String.fromCharCode(unit, Number.parseInt(low[1]!, 16)), end: end + low[0].length });
  } else if (unit <= 0x10ffff) {
    found.push({ letter: String.fromCodePoint(unit), end });
  }
  return found;
}

/** HTML entities, also escaped again as `&amp;lt;`. */
function readEntity(text: string, at: number): ReadonlyArray<ReadLetter> {
  const entity = /^&(?:amp;){0,4}(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,5}));/.exec(text.slice(at, at + 32));
  if (!entity) return [];
  const end = at + entity[0].length;
  if (entity[3]) return ENTITIES.has(entity[3]) ? [{ letter: ENTITIES.get(entity[3])!, end }] : [];
  const code = entity[1] ? Number(entity[1]) : Number.parseInt(entity[2]!, 16);
  return code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? [{ letter: String.fromCodePoint(code), end }] : [];
}

// ─── What to look for ─────────────────────────────────────────────────────────

function needlesFor({ text: whole, placeholder, username }: KnownValue, charset: string | undefined): ReadonlyArray<Needle> {
  if ([...whole].length < SHORTEST_TO_SWAP) return [];
  const needles: Needle[] = [];
  const add = (text: string, rest: Partial<Omit<Needle, "letters" | "placeholder">> = {}) => {
    if ([...text].length >= SHORTEST_TO_SWAP) needles.push({ letters: [...text], alphabet: "exact", between: "", spill: NO_SPILL, ...rest, placeholder });
  };
  // Sites trim what they are sent and may rewrite accents, and it is still the value.
  const written = new Set([whole, whole.trim(), whole.normalize("NFC"), whole.normalize("NFD")]);
  const spellings = new Set([...written].flatMap((text) => [text, ...misread(text, charset)]));
  for (const text of spellings) {
    // A value made of hex digits is the same value in capitals.
    add(text, /^[0-9a-f-]{16,}$/i.test(text) ? { alphabet: "hex" } : {});
    // Forms and mail end their lines with two characters, whatever was typed.
    if (text.includes("\n")) add(text.replace(/\r\n/g, "\n"), { between: "\r" });
    const digits = text.replace(/[\s-]/g, "");
    if (/^\d{6,}$/.test(digits)) add(digits, { between: " -\u00a0" });
  }
  for (const text of new Set([...written].flatMap(damaged))) add(text);
  for (const bytes of new Set([...spellings].flatMap(asBytes))) {
    add(Array.from(bytes, (byte) => byte.charCodeAt(0).toString(16).padStart(2, "0")).join(""), { alphabet: "hex", between: " :-" });
    for (const before of [0, 1, 2]) add(...base64Core(bytes, before));
  }
  if (username !== undefined) {
    for (const text of written) add(btoa(byteString(utf8(`${username}:${text}`))).replace(/=+$/, ""), { alphabet: "base64", between: "\r\n" });
  }
  return needles;
}

/** A string with one character for each byte, which is also how the bytes look when they are read as Latin-1. */
function byteString(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

/** The bytes a program may write a text as: UTF-8, or one byte for each letter where that is possible, as `btoa` does. */
function asBytes(text: string): string[] {
  return /^[\u0000-\u00ff]*$/.test(text) ? [byteString(utf8(text)), text] : [byteString(utf8(text))];
}

/** What Windows-1252 has where Latin-1 has nothing to show, from 0x80 to 0x9F. Programs often read the one as the other. */
const WINDOWS_LETTERS = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

/** How a text looks to a program that takes its bytes for another character set: `ü` becomes `Ã¼`. Many servers read headers like that. */
function misread(text: string, charset: string | undefined): string[] {
  const latin = byteString(utf8(text));
  const windows = latin.replace(/[\u0080-\u009f]/g, (letter) => WINDOWS_LETTERS[letter.charCodeAt(0) - 0x80]!);
  return [latin, windows, ...(charset ? [new TextDecoder(charset).decode(utf8(text))] : [])];
}

/** What a program leaves of a text when it has no way to write some of its letters. The rest of the value would still be readable. */
function damaged(text: string): string[] {
  const foreign = /[^\u0000-\u007f]/gu;
  const plain = text.replace(foreign, "");
  // With next to no plain letters nothing much is left of the value, and a row of question marks would match.
  if (plain === text || plain.length < SHORTEST_TO_SWAP) return [];
  const lengths: ReadonlyArray<(letter: string) => number> = [() => 1, (letter) => letter.length, (letter) => utf8(letter).length];
  return [plain, ...["?", "\ufffd"].flatMap((mark) => lengths.map((lengthOf) => text.replace(foreign, (letter) => mark.repeat(lengthOf(letter)))))];
}

/**
 * The base64 letters that a value fixes when it stands after `before` other
 * bytes (mod 3), whatever those are. The letters on either side hold a few of
 * its bits as well, so they are taken out with it.
 */
function base64Core(bytes: string, before: number): [string, Partial<Needle>] {
  const first = Math.ceil((before * 8) / 6);
  const last = Math.floor(((before + bytes.length) * 8) / 6);
  const spill = { before: before > 0, after: ((before + bytes.length) * 8) % 6 !== 0 };
  return [btoa(`${"\0".repeat(before)}${bytes}\0\0\0`).slice(first, last), { alphabet: "base64", between: "\r\n", spill }];
}

/** The place before the letter that shares bits with the value's first byte, however that letter is written. */
function spillBefore(text: string, at: number): number {
  const letter = /(?:%2[BbFf]|\\\/|[A-Za-z0-9+/_-])$/.exec(text.slice(Math.max(0, at - LONGEST_SPILL), at));
  return letter ? at - letter[0].length : at;
}

/** Past the letter that shares bits with the value's last byte, and the padding that would show where it ended. */
function spillAfter(text: string, end: number, needle: Needle): number {
  if (needle.alphabet !== "base64") return end;
  let at = end;
  if (needle.spill.after) at = readLetters(text, at).find((read) => /^[A-Za-z0-9+/_-]$/.test(read.letter))?.end ?? at;
  for (let padding = readLetters(text, at).find((read) => read.letter === "="); padding; padding = readLetters(text, at).find((read) => read.letter === "=")) at = padding.end;
  return at;
}
