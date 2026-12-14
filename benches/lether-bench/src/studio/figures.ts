/**
 * Figures in a text, and whether a deliverable's figures appear in its
 * sources (grounding).
 *
 * A figure is a percentage (`37%`, `37 %`, `37 percent`, `5 pp`; the first
 * number of a range such as `57 to 70%` too), a multiple (`25x`, `4.3×`),
 * a dollar amount (`$0.52`, `$2.4B`, `$20`) or a count with a scale
 * (`790T`, `100 trillion`, `2M+`, `150k`). Plain numbers and years are not
 * figures: they are too often labels, dates or page numbers.
 *
 * Every figure is normalised to a kind and a value in base units, so `790T`
 * and `790 trillion` are the same figure. A deliverable's figure matches a
 * source figure of the same kind when the source value, written at the
 * deliverable's scale and rounded to the deliverable's decimals, is the
 * deliverable's number: `13%` matches a source's `13.2%`, `0.8T` matches
 * `790T`... but `13.5%` does not match `13.2%`.
 */

export type FigureKind = "percent" | "multiple" | "usd" | "count";

export interface Figure {
  kind: FigureKind;
  /** The value in base units (a percent as written: 37 for 37%). */
  value: number;
  /** The number as written, before the scale. */
  number: number;
  /** Decimals as written. */
  decimals: number;
  /** The multiplier the scale word or letter stands for (1 when none). */
  scale: number;
  /** The text it was read from. */
  text: string;
  /** Character offset in the text it was read from. */
  at: number;
}

const SCALES: Record<string, number> = {
  thousand: 1e3, k: 1e3, K: 1e3,
  million: 1e6, mn: 1e6, m: 1e6, M: 1e6,
  billion: 1e9, bn: 1e9, b: 1e9, B: 1e9,
  trillion: 1e12, tn: 1e12, t: 1e12, T: 1e12,
  quadrillion: 1e15, Q: 1e15,
};

function scaleOf(word: string | undefined): number {
  if (!word) return 1;
  return SCALES[word] ?? SCALES[word.toLowerCase()] ?? 1;
}

/** Spaces, dashes and signs as plain characters, so one pattern reads them all. */
export function normaliseText(text: string): string {
  return text
    .replace(/[  -​  　]/g, " ")
    .replace(/[−‒–—]/g, "-")
    .replace(/％/g, "%")
    .replace(/×/g, "x");
}

function parseNumber(raw: string): { number: number; decimals: number } | undefined {
  const clean = raw.replace(/,(?=\d{3}\b)/g, "");
  if (!/^\d+(\.\d+)?$/.test(clean)) return undefined;
  const dot = clean.indexOf(".");
  return { number: Number(clean), decimals: dot === -1 ? 0 : clean.length - dot - 1 };
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const WORD_SCALE = String.raw`trillion|billion|million|thousand|quadrillion|tn|bn|mn`;
const LETTER_SCALE = String.raw`[TBMKkQ]`;

/** Every figure in a text, in order. */
export function extractFigures(input: string): Figure[] {
  const text = normaliseText(input);
  const found: Figure[] = [];
  const taken: Array<[number, number]> = [];
  const free = (start: number, end: number) => !taken.some(([a, b]) => start < b && end > a);
  const add = (kind: FigureKind, raw: string, scaleWord: string | undefined, at: number, length: number, whole: string) => {
    const parsed = parseNumber(raw);
    if (!parsed) return;
    const scale = scaleOf(scaleWord);
    found.push({ kind, value: parsed.number * scale, number: parsed.number, decimals: parsed.decimals, scale, text: whole.trim(), at });
    taken.push([at, at + length]);
  };
  // Dollar amounts first, so `$2.4B` is not also read as a count.
  for (const m of text.matchAll(new RegExp(String.raw`(?:US)?\$\s?(${NUM})(?:\s?(${WORD_SCALE})\b|(${LETTER_SCALE})\b)?`, "g"))) {
    add("usd", m[1]!, m[2] ?? m[3], m.index!, m[0].length, m[0]);
  }
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.$])(${NUM})(?:\s?(?:-|to|and)\s?(${NUM}))?\s?(%|percent\b|per cent\b|percentage points?\b|pp\b)`, "gi"))) {
    if (!free(m.index!, m.index! + m[0].length)) continue;
    if (m[2] !== undefined) {
      // A range such as "57 to 70%": both ends are percentages.
      add("percent", m[1]!, undefined, m.index!, 0, `${m[1]}%`);
      const second = m.index! + m[0].indexOf(m[2], m[1]!.length);
      add("percent", m[2], undefined, second, m[0].length - (second - m.index!), `${m[2]}%`);
    } else {
      add("percent", m[1]!, undefined, m.index!, m[0].length, m[0]);
    }
  }
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.$])(${NUM})\s?x(?![\w])`, "g"))) {
    if (!free(m.index!, m.index! + m[0].length)) continue;
    add("multiple", m[1]!, undefined, m.index!, m[0].length, m[0]);
  }
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w.$])(${NUM})(?:\s(${WORD_SCALE})\b|\s?(${WORD_SCALE})\b|(${LETTER_SCALE})(?![\w]))`, "g"))) {
    if (!free(m.index!, m.index! + m[0].length)) continue;
    add("count", m[1]!, m[2] ?? m[3] ?? m[4], m.index!, m[0].length, m[0]);
  }
  return found.sort((a, b) => a.at - b.at);
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Does a deliverable's figure agree with a source figure, at the precision the deliverable wrote it? */
export function sameFigure(claim: Figure, source: Figure): boolean {
  if (claim.kind !== source.kind) return false;
  const atClaimScale = source.value / claim.scale;
  return round(atClaimScale, claim.decimals) === round(claim.number, claim.decimals);
}

/** Source figures indexed by kind, for matching many claims. */
export class FigureIndex {
  private readonly byKind = new Map<FigureKind, Figure[]>();
  /** Bare decimals in the sources ("14.37"), for tables whose unit is in a column heading ("Total Tokens (Trillions)"). */
  private readonly bareDecimals = new Set<string>();

  constructor(sources: ReadonlyArray<string>) {
    for (const text of sources) {
      for (const figure of extractFigures(text)) {
        const list = this.byKind.get(figure.kind) ?? [];
        list.push(figure);
        this.byKind.set(figure.kind, list);
      }
      for (const m of text.matchAll(/(?<![\d.,])\d+\.\d+(?![\d.,]*\d)/g)) this.bareDecimals.add(m[0]);
    }
  }

  get size(): number {
    let n = 0;
    for (const list of this.byKind.values()) n += list.length;
    return n;
  }

  match(claim: Figure): Figure | undefined {
    const hit = this.byKind.get(claim.kind)?.find((source) => sameFigure(claim, source));
    if (hit) return hit;
    // A scaled count written with at least three significant digits ("14.37 trillion") also matches the same
    // digits printed bare in a source, where the scale sat in a table's heading. Fewer digits would match by chance.
    const written = claim.number.toFixed(claim.decimals);
    if (claim.kind === "count" && claim.scale > 1 && claim.decimals > 0 && written.replace(/^0+|\./g, "").length >= 3 && this.bareDecimals.has(written)) {
      return { ...claim, text: written, at: -1 };
    }
    return undefined;
  }
}

export interface Grounding {
  /** Figures found in the text. */
  total: number;
  matched: number;
  /** matched / total; null when there were no figures. */
  share: number | null;
  /** Figures with no counterpart in the sources, as written (first 40). */
  unmatched: string[];
  /** A few matched ones with the source text they matched, for the record. */
  examples: Array<{ claim: string; source: string }>;
}

export function ground(text: string, index: FigureIndex): Grounding {
  const figures = extractFigures(text);
  const unmatched: string[] = [];
  const examples: Grounding["examples"] = [];
  let matched = 0;
  for (const figure of figures) {
    const hit = index.match(figure);
    if (hit) {
      matched++;
      if (examples.length < 8) examples.push({ claim: figure.text, source: hit.text });
    } else if (unmatched.length < 40) {
      unmatched.push(figure.text);
    }
  }
  return { total: figures.length, matched, share: figures.length ? matched / figures.length : null, unmatched, examples };
}
