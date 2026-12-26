import assert from "node:assert/strict";
import { checkDocument, type DocumentHost } from "../src/check";
import type { DataFields, TerminalDocument, TerminalProblem } from "../src/document";
import { readDraft } from "../src/read";
import type { StoredTerminal, TerminalReader } from "../src/terminal";

/** A description in YAML, indented to fit the test around it. */
export function yaml(strings: TemplateStringsArray, ...values: unknown[]): string {
  const text = String.raw({ raw: strings }, ...values).replace(/^\n/, "");
  const indent = Math.min(...text.split("\n").filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return text.split("\n").map((line) => line.slice(indent)).join("\n");
}

export function check(text: string, host: DocumentHost = {}) {
  const read = readDraft({ text });
  assert.deepEqual(read.problems, []);
  const checked = checkDocument(read.draft, host);
  return { ...checked, leftOut: [...read.leftOut, ...checked.leftOut] };
}

export function documentOf(text: string, host: DocumentHost = {}): TerminalDocument {
  const checked = check(text, host);
  assert.ok(checked.ok, "problems" in checked ? JSON.stringify(checked.problems) : "");
  return (checked as { document: TerminalDocument }).document;
}

/** The places and words of what is wrong with a description, whoever finds it. */
export function problemsOf(text: string, host: DocumentHost = {}): string[] {
  const read = readDraft({ text });
  const checked = read.problems.length ? { problems: read.problems } : checkDocument(read.draft, host);
  return ("problems" in checked ? checked.problems : []).map(lineOf);
}

export function lineOf({ at, problem }: TerminalProblem): string {
  return `${at}: ${problem}`;
}

/** A terminal as the store has it, without going through one. */
export function stored(text: string, extra: Partial<StoredTerminal> = {}, host: DocumentHost = {}): StoredTerminal {
  const { state, ...document } = documentOf(text, host);
  return {
    id: "trm_test", token: "token", agent: "ada", document,
    ...(state ? { state } : {}), ...(document.layers ? { stack: document.stack ?? [] } : {}),
    status: "open", revision: 1, told: 1, created_at: "2026-12-26T09:00:00.000Z", expires_at: "2026-12-29T09:00:00.000Z",
    answers: [], changes: [], changes_from: 1, requests: {}, ...extra,
  };
}

export const owner: TerminalReader = { access: "full", by: { id: "usr_81", name: "Jo", outside: false } };
export const stranger: TerminalReader = { access: "full" };

export const BUSES = yaml`
  title: Which bus?
  prompt: Both arrive before noon.
  tabs:
    - id: early
      label: 6:30 departure
      headline: {value: "KES 1,450", kind: price}
      summary: Direct, 4h 15m
      inputs:
        - {id: seats, kind: number, label: Seats, initial: 1}
      buttons:
        - {id: pick, label: Pick this one, style: primary, value: KQ-0630}
    - id: late
      label: 8:00 departure
      headline: {value: "KES 1,200", kind: price}
      summary: One stop, 3h 50m
      buttons:
        - {id: pick, label: Pick this one, value: KQ-0800}
`;

export const LISBON = yaml`
  title: Where to stay in Lisbon
  state:
    listings:
      - {id: l1, lat: 38.711, lng: -9.131, name: Alfama loft, price: €120}
      - {id: l2, lat: 38.715, lng: -9.142, name: Baixa studio, price: €95}
    selected: null
    guests: 2
  background:
    type: map
    props:
      pin_label: "{{$item.price}}"
    bind:
      pins: listings
      selected: selected
    on:
      select:
        - {op: push, layer: stay}
  layers:
    - id: results
      kind: rail
      title: 12 to 15 December
      selected: selected
      list:
        from: listings
        title: "{{$item.name}}"
        value: "{{$item.price}}"
        on_tap:
          - {op: push, layer: stay}
    - id: stay
      kind: detail
      title: "{{listings.@selected.name}}"
      when: {exists: selected}
      inputs:
        - {id: guests, kind: number, label: Guests}
      buttons:
        - id: reserve
          label: Reserve
          style: primary
          value: "{{selected}}"
          confirm: Reserve at {{listings.@selected.price}} a night?
`;

export const fields = (value: unknown) => value as DataFields;
