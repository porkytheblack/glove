// How long a terminal stays open.

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** What a terminal gets when its document says nothing. */
export const DEFAULT_EXPIRY = "3d";

/** `90m`, `12h`, `3d` or a moment with its time zone, as a time. Undefined when it is none of these. */
export function expiryTime(written: string, now: Date): Date | undefined {
  const text = written.trim();
  const duration = /^(\d+(?:\.\d+)?)\s*([smhdw])$/i.exec(text);
  const time = duration
    ? now.getTime() + Number(duration[1]) * UNITS[duration[2]!.toLowerCase()]!
    : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? Date.parse(text.replace(" ", "T")) : NaN;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? undefined : date;
}
