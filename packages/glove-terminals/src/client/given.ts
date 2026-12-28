// What a person has put in, until it is sent.

import type { TerminalInput } from "../document";
import { writeOut } from "../path";
import { chosenAtFirst } from "../web/shown";

export interface GivenPlace {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy_m?: number;
}

export type Given =
  | { readonly text: string }
  | { readonly chosen: ReadonlyArray<string>; readonly added: ReadonlyArray<{ readonly id: string; readonly name: string }> }
  | { readonly place: GivenPlace };

/** What an input holds before anybody has touched it. */
export function givenAtFirst({ kind, initial }: TerminalInput): Given {
  if (kind === "choice" || kind === "file") return { chosen: chosenAtFirst(initial), added: [] };
  return { text: kind === "secret" || kind === "location" || initial === undefined ? "" : writeOut(initial) };
}

/** What goes with an answer: `null` for nothing. The host reads it once more and has the last word. */
export function valueOf({ kind, multiple }: TerminalInput, given: Given): unknown {
  if ("place" in given) return given.place;
  if ("chosen" in given) {
    const ids = [...given.chosen, ...given.added.map((file) => file.id)];
    return !ids.length ? null : kind === "choice" && !multiple ? ids[0] : ids;
  }
  if (!given.text.trim()) return null;
  const number = Number(given.text);
  return kind === "number" && Number.isFinite(number) ? number : given.text;
}

/** A place as exactly as it was asked for. Two decimals are about a kilometre, and the rest never leaves the device. */
export function placeAs(precision: TerminalInput["precision"], { lat, lng, accuracy_m }: GivenPlace): GivenPlace {
  if (precision === "exact") return { lat, lng, ...(accuracy_m === undefined ? {} : { accuracy_m: Math.round(accuracy_m) }) };
  const round = (value: number) => Math.round(value * 100) / 100;
  return { lat: round(lat), lng: round(lng), accuracy_m: Math.max(Math.round(accuracy_m ?? 0), 1_000) };
}
