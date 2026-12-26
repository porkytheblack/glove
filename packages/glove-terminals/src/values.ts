// The values people give: what each kind of input holds, and whether it fits.

import type { Data, TerminalInput, TerminalInputKind } from "./document";
import { isFields } from "./objects";
import { same } from "./path";

export const INPUT_KINDS: ReadonlyArray<TerminalInputKind> = ["text", "number", "email", "phone", "date", "choice", "file", "location", "secret"];

export type ReadValue = { readonly value: Data } | { readonly problem: string };

/** Whether a stored file may be given for this input: one the host kept for this terminal. */
export type KnownFile = (id: string) => boolean;

/** Nothing was given: not zero, and not false. */
export function isBlank(value: Data): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && value.length === 0);
}

function isDay(text: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!parts) return false;
  const [year, month, day] = parts.slice(1).map(Number) as [number, number, number];
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Read what was given for an input as the kind of value it holds. The value must not be blank. */
export function readValue(input: TerminalInput, given: Data, knownFile: KnownFile = () => false): ReadValue {
  const text = typeof given === "string" ? given.trim() : typeof given === "number" ? String(given) : undefined;
  switch (input.kind) {
    case "text":
      return typeof given === "string" ? { value: given } : text !== undefined ? { value: text } : { problem: "This takes text." };
    case "number": {
      const value = text === undefined ? NaN : Number(text);
      return Number.isFinite(value) ? { value } : { problem: "This takes a number." };
    }
    case "email":
      return text && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? { value: text } : { problem: "This takes an email address." };
    case "phone":
      return text && /^\+?[\d\s().-]+$/.test(text) && text.replace(/\D/g, "").length >= 5 ? { value: text } : { problem: "This takes a phone number." };
    case "date":
      return text && isDay(text) ? { value: text } : { problem: "This takes a day, as in 2026-12-28." };
    case "choice": {
      const chosen = (Array.isArray(given) ? given : [given]).map((id) => input.options?.find((option) => same(option.id, id))?.id);
      if (chosen.includes(undefined)) return { problem: "This is not one of the options." };
      if (input.multiple) return { value: [...new Set(chosen)] };
      return chosen.length === 1 ? { value: chosen[0] } : { problem: "Only one option can be picked." };
    }
    case "file": {
      const files = (Array.isArray(given) ? given : [given]).map(String);
      if (files.length > 1 && !input.multiple) return { problem: "Only one file can be given." };
      return files.every((id) => input.options?.some((option) => option.id === id) || knownFile(id)) ? { value: files } : { problem: "This file isn't here. Add it again." };
    }
    case "location": {
      const { lat, lng, accuracy_m } = isFields(given) ? given : {} as Record<string, Data>;
      if (!isCoordinate(lat, 90) || !isCoordinate(lng, 180)) return { problem: "This takes a place." };
      // About a kilometre, which is close enough for most questions.
      const place = (value: number) => input.precision === "exact" ? value : Math.round(value * 100) / 100;
      const accuracy = typeof accuracy_m === "number" && Number.isFinite(accuracy_m) && accuracy_m >= 0 ? Math.round(accuracy_m) : undefined;
      return { value: { lat: place(lat), lng: place(lng), ...(accuracy === undefined ? {} : { accuracy_m: input.precision === "exact" ? accuracy : Math.max(accuracy, 1000) }) } };
    }
    case "secret":
      return { problem: "A secret is given apart from the other values." };
  }
}

function isCoordinate(value: Data, limit: number): value is number {
  return typeof value === "number" && Math.abs(value) <= limit;
}
