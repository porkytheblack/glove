// From source text to a draft: the fields of a terminal with their types
// settled and their ids in order. What the draft says is checked later, once
// it is merged into the terminal it changes or the template it fills.

import type { Data, DataFields, TerminalDraft, TerminalProblem } from "./document";
import { data, flag, list, listOrOne, named, number, oneOf, shape, text, textOrData, type Field, type FieldReport } from "./fields";
import { mapHoles } from "./path";
import { SourceError, dataSource, readSource, type SourceFormat, type SourceNode } from "./source/index";

const condition: Field = shape(() => ({
  exists: text,
  equals: shape({ path: text, value: data }, "equals"),
  in: shape({ path: text, values: list(data) }, "in"),
  not: condition,
  all: list(condition),
  any: list(condition),
}), "a condition");

const cacheWrite = shape({ op: text, table: text, id: textOrData, row: named(data), set: named(data), if: named(data) }, "a write");

const operation = shape({
  op: text, key: text, value: data, layer: text, event: text, payload: data, cache: text, write: list(cacheWrite),
}, "an operation");

const fact = shape({ name: text, value: text, kind: oneOf("price", "time", "link"), icon: text, tone: text, when: condition }, "a fact");

/** The fields of something, or only the one that matters most, as a text. */
const shapeOr = (name: string, fields: Field): Field => (node, at, report) =>
  node.fields() || node.nothing ? fields(node, at, report) : { [name]: text(node, at, report) };

const image = shapeOr("url", shape({ url: text, file: text, alt: text, when: condition }, "a picture"));

const headline = shapeOr("value", shape({ value: text, caption: text, kind: oneOf("price", "time"), tone: text }, "a headline"));

const option = shape({ id: text, label: text, detail: text, icon: text, remove: flag }, "an option");

const input = shape({
  id: text, kind: text, label: text, required: flag, initial: textOrData, placeholder: text, multiline: flag, multiple: flag,
  options: list(option), display: oneOf("list", "menu"), accept: listOrOne(text), precision: oneOf("approximate", "exact"),
  bind: text, icon: text, when: condition, remove: flag,
}, "an input");

const ignored: Field = () => undefined;

const button = shape({
  id: text, label: text, style: oneOf("primary", "danger"), value: textOrData, confirm: text, quiet: flag, skip_inputs: flag,
  action: shape({ tool: text, input: named(data), account: text }, "an action"),
  on_tap: list(operation), icon: text, tone: text, when: condition, remove: flag,
  // The host's to say.
  does: ignored, unavailable: ignored, needs_sign_in: ignored,
}, "a button");

const items = shape({
  items: list(data), from: text, title: text, detail: text, value: text, badge: text, image: text, icon: text, facts: list(fact),
  section: text, buttons: list(button), on_tap: list(operation), when: condition,
}, "a list");

const panel = {
  id: text, icon: text, tone: text, summary: text, content: text,
  headline,
  facts: list(fact), images: list(image),
  files: list(shape({ file: text, name: text }, "a file")),
  list: items,
  source: shape({ url: text, name: text, read_at: text }, "a source"),
  inputs: list(input), buttons: list(button), when: condition, remove: flag,
};

const terminal = shape({
  title: text, prompt: text, mode: oneOf("single", "multi"), layout: oneOf("tabs", "carousel", "compare"), expires: text, lang: text, version: number,
  tabs: list(shape({ ...panel, label: text }, "a tab")),
  layers: list(shape({ ...panel, title: text, kind: oneOf("rail", "sheet", "detail", "form", "confirm"), selected: text }, "a layer")),
  rows: named(shape({ cache: text, query: text, args: named(data) }, "rows")),
  state: named(data),
  background: shape({ type: text, props: named(data), bind: named(text), on: named(list(operation)) }, "a background"),
  stack: listOrOne(text),
  door: shape({ line: text, icon: text, open: text }, "a door"),
  template: text,
  // Read later, once the template it fills says what each field holds.
  data: ignored,
}, "a terminal");

export interface ReadDraft {
  readonly draft: TerminalDraft;
  /** What a template is to be filled with. */
  readonly data?: SourceNode;
  /** Why it can't work, whatever else it says. */
  readonly problems: TerminalProblem[];
  readonly leftOut: TerminalProblem[];
}

/** A description as an agent gives it: text in one of the formats, or the arguments of a call. */
export type TerminalSource = { readonly text: string; readonly format?: SourceFormat } | { readonly document: Data };

/** Read a description. Text that can't be read is a problem like any other, with the line it is on. */
export function readDraft(source: TerminalSource): ReadDraft {
  const report: FieldReport & { problems: TerminalProblem[] } = { leftOut: [], problems: [] };
  try {
    const node: SourceNode = "text" in source ? readSource(source.text, source.format) : dataSource(source.document);
    if (!node.fields()) return { draft: {}, problems: [{ at: "", problem: "A terminal is a set of fields, and the first of them is its title." }], leftOut: [] };
    const draft = terminal(node, "", report) as TerminalDraft;
    settleIds(draft, report.problems);
    const data = node.fields()!.get("data");
    return { draft, ...(data ? { data } : {}), problems: report.problems, leftOut: report.leftOut };
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    return { draft: {}, problems: [{ at: "", problem: error.message }], leftOut: [] };
  }
}

/** The fields of a draft that is still being written. Only for drawing: nothing in it is checked. */
export function readUnfinished(node: SourceNode): TerminalDraft | undefined {
  if (!node.fields()) return undefined;
  try {
    const draft = terminal(node, "", { leftOut: [] }) as TerminalDraft;
    settleIds(draft, []);
    return draft;
  } catch (error) {
    if (error instanceof SourceError) return undefined;
    throw error;
  }
}

// ─── Ids ──────────────────────────────────────────────────────────────────────

/** An id as every host writes it: lower-case letters, digits, `-` and `_`. */
export function toId(written: string): string {
  return written.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
}

function idFromLabel(label: string, fallback: string): string {
  return label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || fallback;
}

type Entry = DataFields & { id?: string };
const entries = (value: Data): Entry[] => Array.isArray(value) ? value as Entry[] : [];

/** Give every entry an id in the one form ids have, here and wherever one is used. */
function settleIds(draft: TerminalDraft, problems: TerminalProblem[]): void {
  settleList(draft.tabs, "tab", "tabs", problems);
  settleList(draft.layers, "layer", "layers", problems);
  if (Array.isArray(draft.stack)) draft.stack = draft.stack.map((id) => toId(String(id)));
  for (const [name, panels] of [["tabs", entries(draft.tabs)], ["layers", entries(draft.layers)]] as const) {
    panels.forEach((one, index) => {
      const at = `${name}[${index}]`;
      for (const field of entries(one.inputs)) tieToKey(field, name === "layers" ? draft.state : undefined);
      settleList(one.inputs, "input", `${at}.inputs`, problems);
      entries(one.inputs).forEach((field, place) => settleList(field.options, "option", `${at}.inputs[${place}].options`, problems));
      settleButtons(one.buttons, `${at}.buttons`, problems);
      const of = one.list as DataFields | null | undefined;
      settleButtons(of?.buttons, `${at}.list.buttons`, problems);
      settleOperations(of?.on_tap);
    });
  }
  const events = (draft.background as DataFields | null | undefined)?.on as DataFields | null | undefined;
  for (const operations of Object.values(events ?? {})) settleOperations(operations);
}

/** An input whose id has to change stays tied to the key it was named after. */
function tieToKey(field: Entry, state: Data): void {
  if (field.id && field.bind === undefined && toId(field.id) !== field.id && state && Object.hasOwn(state as object, field.id)) field.bind = field.id;
}

function settleList(value: Data, what: string, at: string, problems: TerminalProblem[]): void {
  const taken = new Set<string>();
  const all = entries(value);
  all.forEach((entry, index) => {
    if (!entry.id) return;
    entry.id = toId(entry.id);
    if (taken.has(entry.id)) problems.push({ at: `${at}[${index}].id`, problem: `Two ${what}s here have the id "${entry.id}".` });
    taken.add(entry.id);
  });
  // The ones without an id come second, so that they never take a given one.
  all.forEach((entry, index) => {
    if (entry.id) return;
    const wanted = idFromLabel(String(entry.label ?? entry.title ?? ""), `${what}-${index + 1}`);
    let id = wanted;
    for (let next = 2; taken.has(id); next++) id = `${wanted}-${next}`;
    taken.add(entry.id = id);
  });
}

function settleButtons(value: Data, at: string, problems: TerminalProblem[]): void {
  settleList(value, "button", at, problems);
  for (const one of entries(value)) {
    settleOperations(one.on_tap);
    const action = one.action as DataFields | null | undefined;
    if (action?.input) action.input = settleInputHoles(action.input);
  }
}

function settleOperations(value: Data): void {
  for (const operation of entries(value)) {
    if (typeof operation.layer === "string") operation.layer = toId(operation.layer);
    for (const field of ["payload", "write", "value"]) if (operation[field] !== undefined) operation[field] = settleInputHoles(operation[field]);
  }
}

function settleInputHoles(value: Data): Data {
  if (typeof value === "string") return mapHoles(value, (path) => path.replace(/^\$inputs\.([A-Za-z0-9_-]+)/, (_, id: string) => `$inputs.${toId(id)}`));
  if (Array.isArray(value)) return value.map(settleInputHoles);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, settleInputHoles(field)]));
  return value;
}
