// What a field holds: whether a value fits its type, and the form it is kept
// in. Values come from a model, a form or a webhook, so text that says a
// number or true/false fits a field that holds one.

import type { CacheField, CacheFieldType } from "./types.js";

/** The value in the form it is kept in, or what is wrong with it. */
export type Fitted =
  | { readonly value: unknown; readonly problem?: undefined }
  | { readonly problem: string; readonly value?: undefined };

const JSON_NUMBER = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^(\d{4}-\d{2}-\d{2})[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d+))?(?:[Zz]|([+-])([01]\d|2[0-3]):([0-5]\d))$/;

/** How deep a `json` value may go. Deeper ones are a mistake, and would overflow the stack of what reads them. */
const DEEPEST_JSON = 100;

const FITS: Readonly<Record<CacheFieldType, string>> = {
  text: "Give text.",
  integer: "Give a whole number, such as 42.",
  number: "Give a number, such as 42.5.",
  boolean: "Give true or false.",
  date: "Give a day as YYYY-MM-DD, such as 2026-12-26.",
  timestamp: "Give a moment with its zone, such as 2026-12-26T09:12:00Z.",
  json: "Give a JSON value.",
};

export const FIELD_TYPES = Object.keys(FITS) as ReadonlyArray<CacheFieldType>;

export function isFieldType(value: unknown): value is CacheFieldType {
  return typeof value === "string" && Object.hasOwn(FITS, value);
}

/** Fit a value to a field: its type, whether it may be empty, and the values it is limited to. */
export function fitField(field: CacheField, value: unknown): Fitted {
  if (value === null || value === undefined) {
    return field.optional ? { value: null } : { problem: `This field needs a value. ${FITS[field.type]}` };
  }
  const fitted = fitType(field.type, value);
  if (fitted.problem !== undefined || !field.values || field.values.includes(fitted.value as string)) return fitted;
  return { problem: `Give one of ${field.values.map(show).join(", ")}. This is ${show(fitted.value)}.` };
}

/** Fit a value to a type. */
export function fitType(type: CacheFieldType, value: unknown): Fitted {
  switch (type) {
    case "text": return fitText(value);
    case "integer":
    case "number": return fitNumber(type, value);
    case "boolean":
      if (value === true || value === "true") return { value: true };
      return value === false || value === "false" ? { value: false } : wrong(type, value);
    case "date": return typeof value === "string" && isDay(value) ? { value } : wrong(type, value);
    case "timestamp": return fitMoment(value);
    case "json": return fitJson(value);
  }
}

/**
 * Write a kept value into another type, for a change of design. It has to
 * mean exactly the same there, so nothing is rounded or cut.
 */
export function convertExactly(type: CacheFieldType, value: unknown): Fitted {
  const fitted = fitType(type, value);
  if (fitted.problem !== undefined || typeof value !== "string") return fitted;
  if ((type === "integer" || type === "number") && decimal(value) !== decimal(String(fitted.value))) {
    return { problem: `${show(value)} has more digits than a number can keep.` };
  }
  if (type === "timestamp" && /[1-9]/.test(MOMENT.exec(value)?.[5]?.slice(3) ?? "")) {
    return { problem: `${show(value)} is finer than a thousandth of a second, which a timestamp can't keep.` };
  }
  return fitted;
}

function wrong(type: CacheFieldType, value: unknown): Fitted {
  return { problem: `${FITS[type]} This is ${show(value)}.` };
}

function fitText(value: unknown): Fitted {
  if (typeof value === "string") return { value };
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return { value: String(value) };
  return wrong("text", value);
}

function fitNumber(type: "integer" | "number", value: unknown): Fitted {
  const text = typeof value === "string" && JSON_NUMBER.test(value) ? value : undefined;
  const number = text === undefined ? value : Number(text);
  if (typeof number !== "number" || !Number.isFinite(number)) return wrong(type, value);
  const whole = text === undefined ? Number.isInteger(number) : isWhole(text);
  if (type === "integer" && !whole) return wrong(type, value);
  // Text can say more digits than a number keeps. A long id that came out with
  // other digits would be wrong without anyone noticing, so it is refused. The
  // far decimals of a measurement are rounded, as reading JSON does.
  const changed = text !== undefined && decimal(text) !== decimal(String(number));
  if (whole && (changed || (type === "integer" && !Number.isSafeInteger(number)))) {
    return { problem: `${show(value)} has more digits than a number can keep. Keep it in a text field.` };
  }
  return { value: number === 0 ? 0 : number };
}

/** A decimal number without the zeros that don't matter, so `4.50` and `45e-1` come out the same. */
function decimal(text: string): string {
  const [, sign, whole, fraction = "", exponent = "0"] = JSON_NUMBER.exec(text)!;
  const digits = (whole + fraction).replace(/^0+/, "");
  const significant = digits.replace(/0+$/, "");
  if (!significant) return "0";
  return `${sign}${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}`;
}

function isWhole(text: string): boolean {
  return !decimal(text).includes("e-");
}

function isDay(text: string): boolean {
  if (!DAY.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(text);
}

/** A moment is kept in UTC and to the millisecond, so two of them compare and sort. */
function fitMoment(value: unknown): Fitted {
  // A YAML reader and a database driver both give a Date for a moment.
  const text = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : value;
  const parts = typeof text === "string" ? MOMENT.exec(text) : null;
  if (!parts || !isDay(parts[1])) return wrong("timestamp", value);
  const [, day, hours, minutes, seconds, fraction = "", sign, offsetHours = "0", offsetMinutes = "0"] = parts;
  const offset = (Number(offsetHours) * 60 + Number(offsetMinutes)) * 60_000 * (sign === "-" ? -1 : 1);
  const kept = new Date(Date.parse(`${day}T${hours}:${minutes}:${seconds}.${fraction.slice(0, 3).padEnd(3, "0")}Z`) - offset).toISOString();
  // Outside the years 0000 to 9999 an ISO date has another length, and wouldn't sort.
  return /^\d{4}-/.test(kept) ? { value: kept.replace(".000Z", "Z") } : wrong("timestamp", value);
}

class NotJson extends Error {}

function fitJson(value: unknown): Fitted {
  try {
    return { value: copyJson(value) };
  } catch (error) {
    if (error instanceof NotJson) return { problem: error.message };
    throw error;
  }
}

/** Copy a JSON value, and refuse what JSON doesn't have instead of dropping it. */
export function copyJson(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value === 0 ? 0 : value;
  if (typeof value !== "object") throw new NotJson(`JSON has no value for ${show(value)}.`);
  if (depth === DEEPEST_JSON) throw new NotJson(`This is more than ${DEEPEST_JSON} levels deep.`);
  if (Array.isArray(value)) return Array.from(value, (entry) => entry === undefined ? null : copyJson(entry, depth + 1));
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON === "function") return copyJson(toJSON.call(value), depth + 1);
  if (Object.prototype.toString.call(value) !== "[object Object]") throw new NotJson(`JSON has no value for ${show(value)}.`);
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([name, entry]) => [name, copyJson(entry, depth + 1)]));
}

/** Two kept values are the same. The order of the names in an object doesn't matter. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((entry, index) => sameValue(entry, b[index]));
  }
  const names = Object.keys(a);
  return names.length === Object.keys(b).length
    && names.every((name) => Object.hasOwn(b, name) && sameValue((a as Record<string, unknown>)[name], (b as Record<string, unknown>)[name]));
}

/** A value as a sentence can say it. */
export function show(value: unknown): string {
  if (value === null || value === undefined) return "empty";
  if (typeof value === "string") return JSON.stringify(value.length > 60 ? `${[...value.slice(0, 80)].slice(0, 40).join("")}…` : value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return value instanceof Date ? "a Date" : "an object";
  return `a ${typeof value}`;
}
