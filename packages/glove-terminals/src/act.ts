// Working out what an act comes to.
//
// A client says what the person did and never what it means: that is worked
// out here, from the terminal the host stored. Nothing in this file stores
// anything, so the same steps can be tried, thrown away and tried again.

import { DOCUMENT_BYTES } from "./check";
import type { Data, DataFields, TerminalBackground, TerminalButton, TerminalInput, TerminalLayer, TerminalOperation, TerminalPanel, TerminalTab } from "./document";
import { isFields } from "./objects";
import { closeLayer, runOperations, type Effects } from "./operations";
import { fillData, fillText, fillValue, holds, same, type Scope } from "./path";
import { allowance, decides, itemScope, itemsOf, onCard, panelsOf, plannedAction, scopeOf, writes } from "./present";
import type {
  ActOutcome, ActRequest, AnswerVia, InputProblem, RecordedAnswer, StoredTerminal, TerminalAct, TerminalPerson, TerminalReader,
} from "./terminal";
import { isBlank, readValue, type KnownFile } from "./values";

/** What one act comes to, if the terminal and its caches take it. */
export interface Step extends Effects {
  readonly ok: true;
  readonly answer?: RecordedAnswer;
  /** What was typed into secret inputs, to be kept before the step counts. */
  readonly secrets: ReadonlyArray<{ readonly input: string; readonly value: string }>;
}

export interface Refused {
  readonly ok: false;
  readonly outcome: Exclude<ActOutcome, "answered" | "done">;
  readonly problems?: ReadonlyArray<InputProblem>;
}

export interface ActContext {
  readonly reader: TerminalReader;
  readonly by: TerminalPerson;
  readonly via: AnswerVia;
  readonly now: Date;
  /** The revision the person was looking at. */
  readonly revision: number;
  /** Revisions that the acts before this one made, in the same request. */
  readonly mine?: ReadonlySet<number>;
  /** References of the secrets kept for this act, by input. */
  readonly references?: Readonly<Record<string, string>>;
  readonly knownFile?: KnownFile;
}

/** Read a request a client sent. Undefined when it isn't one. */
export function readActRequest(body: unknown): ActRequest | undefined {
  if (!isFields(body) || typeof body.key !== "string" || !body.key || body.key.length > 200) return undefined;
  if (typeof body.revision !== "number" || !Number.isInteger(body.revision) || !Array.isArray(body.acts) || body.acts.length > 100) return undefined;
  const acts = body.acts.map(readAct);
  return acts.every((act) => act !== undefined) ? { key: body.key, revision: body.revision, acts: acts as TerminalAct[] } : undefined;
}

function readAct(act: Data): TerminalAct | undefined {
  if (!isFields(act)) return undefined;
  const name = (value: Data) => typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
  switch (act.act) {
    case "tap": {
      const [tab, button, item] = [name(act.tab), name(act.button), name(act.item)];
      return {
        act: "tap",
        ...(tab === undefined ? {} : { tab }), ...(button === undefined ? {} : { button }), ...(item === undefined ? {} : { item }),
        ...(isFields(act.inputs) ? { inputs: act.inputs } : {}),
        ...(isFields(act.secrets) ? { secrets: Object.fromEntries(Object.entries(act.secrets).filter((entry): entry is [string, string] => typeof entry[1] === "string")) } : {}),
      };
    }
    case "set": {
      const key = name(act.key);
      return key === undefined ? undefined : { act: "set", key, value: act.value ?? null };
    }
    case "event": {
      const event = name(act.event);
      return event === undefined ? undefined : { act: "event", event, ...(isFields(act.data) ? { data: act.data } : {}) };
    }
    case "close": {
      const layer = name(act.layer);
      return { act: "close", ...(layer === undefined ? {} : { layer }) };
    }
    default:
      return undefined;
  }
}

/** What an act comes to on the terminal as it stands. */
export function workOut(terminal: StoredTerminal, act: TerminalAct, context: ActContext): Step | Refused {
  const step = act.act === "tap" ? tap(terminal, act, context)
    : act.act === "set" ? set(terminal, act.key, act.value, context)
    : act.act === "event" ? raise(terminal, act.event, act.data ?? {}, context)
    : done(terminal, { stack: closeLayer(terminal.stack ?? [], act.layer) });
  if (step.ok && step.state !== terminal.state && tooLarge(step.state)) return refused("invalid", [{ input: act.act === "set" ? act.key : "", problem: "This is more than can be kept here." }]);
  return step;
}

const refused = (outcome: Refused["outcome"], problems?: ReadonlyArray<InputProblem>): Refused => ({ ok: false, outcome, ...(problems ? { problems } : {}) });

const done = (terminal: StoredTerminal, effects: Partial<Effects>): Step => ({
  ok: true, state: terminal.state ?? {}, stack: terminal.stack ?? [], events: [], writes: [], decides: false, secrets: [], ...effects,
});

/** Nothing on the screen offers it, or no longer does. */
const notOffered = (terminal: StoredTerminal, context: ActContext): Refused =>
  refused(context.revision < terminal.changes_from || terminal.changes.some((change) => change.revision > context.revision) ? "changed" : "unchanged");

function tooLarge(value: Data): boolean {
  return new TextEncoder().encode(JSON.stringify(value)).length > DOCUMENT_BYTES;
}

/** Whether a panel is on the screen of anybody who has this terminal open, as a card or as a full screen. */
function offered(terminal: StoredTerminal, panel: TerminalTab | TerminalLayer, scope: Scope): boolean {
  if (!holds(panel.when, scope)) return false;
  return !terminal.document.layers || onCard(panel) || (terminal.stack ?? []).includes(panel.id);
}

const visible = (panel: TerminalPanel, scope: Scope): TerminalInput[] => (panel.inputs ?? []).filter((input) => holds(input.when, scope));

// ─── A tap ────────────────────────────────────────────────────────────────────

function tap(terminal: StoredTerminal, act: Extract<TerminalAct, { act: "tap" }>, context: ActContext): Step | Refused {
  const { document } = terminal;
  const full = document.layers !== undefined;
  const scope = scopeOf(terminal);
  const panels = panelsOf(document);
  const panel = act.tab === undefined && panels.length === 1 ? panels[0] : panels.find((one) => one.id === act.tab);
  if (!panel || !offered(terminal, panel, scope)) return notOffered(terminal, context);
  if (terminal.answers.some((answer) => answer.tab === panel.id)) return refused("unchanged");

  const listed = act.item === undefined || !panel.list || !holds(panel.list.when, scope)
    ? undefined
    : itemsOf(panel.list, scope).find((one) => one.id === act.item);
  if (act.item !== undefined && !listed) return notOffered(terminal, context);
  const here = listed ? itemScope(scope, listed) : scope;
  const item: Scope = listed ? { $item: listed.item, $index: listed.index } : {};
  const live = (state: DataFields) => scopeOf(terminal, state);

  if (act.button === undefined) {
    const selects = (panel as TerminalLayer).selected;
    if (!listed || (!panel.list!.on_tap && !selects)) return notOffered(terminal, context);
    const state = selects ? { ...terminal.state, [selects]: idOf(listed.item, listed.id) } : terminal.state ?? {};
    return done(terminal, runOperations(panel.list!.on_tap ?? [], { state, stack: terminal.stack ?? [] }, live, item));
  }

  const button = (listed ? panel.list!.buttons : panel.buttons)?.find((one) => one.id === act.button);
  if (!button || !holds(button.when, here)) return notOffered(terminal, context);
  const { unavailable, needs_sign_in } = allowance(panel.id, button, context.reader);
  if (unavailable) return refused("unchanged");
  if (needs_sign_in) return refused("sign_in");
  if ((decides(button) || writes(button)) && differs(terminal, panel.id, listed?.id, context)) return refused("changed");

  const inputs = listed ? [] : visible(panel, scope);
  if (context.via !== "tap") {
    const asksForMore = !button.skip_inputs && inputs.some((input) => input.required && (input.kind === "secret" || (input.kind === "file" && !input.options?.length)));
    if (button.confirm || asksForMore) return refused("needs_tap");
  }

  const given = gather(terminal, inputs, act, button, context);
  if ("problems" in given) return refused("invalid", given.problems);
  const before = full ? { ...terminal.state, ...Object.fromEntries(inputs.flatMap((input) => input.bind && input.id in given.values && input.kind !== "secret" ? [[input.bind, given.values[input.id]]] : [])) } : terminal.state ?? {};
  const effects = runOperations(button.on_tap ?? [{ op: "decide" }], { state: before, stack: terminal.stack ?? [] }, live, { ...item, $inputs: given.values });
  if (!effects.decides) return { ok: true, ...effects, secrets: given.secrets };

  const now = { ...live(effects.state), ...item };
  const value = typeof button.value === "string" ? fillValue(button.value, now) : fillData(button.value, now);
  const planned = button.action && plannedAction(button.action, now, inputs, given.values);
  const answer: RecordedAnswer = {
    tab: panel.id,
    button: button.id,
    label: fillText(button.label, now),
    ...(value === undefined ? {} : { value }),
    inputs: Object.fromEntries(Object.entries(given.values).filter(([id]) => !inputs.some((input) => input.id === id && input.kind === "secret"))),
    by: context.by,
    via: context.via,
    at: context.now.toISOString(),
    ...(planned ? { action: { state: "pending" as const }, call: { tool: planned.tool, input: planned.input ?? {}, ...(planned.account ? { account: planned.account } : {}) } } : {}),
    ...(given.secrets.length ? { secrets: given.secrets.map(({ input }) => ({ input, ...(context.references?.[input] ? { reference: context.references[input] } : {}) })) } : {}),
    ...(full ? { state: withoutPlaces(terminal, effects.state, panel.id) } : {}),
  };
  return { ok: true, ...effects, answer, secrets: given.secrets };
}

const idOf = (item: Data, id: string): Data => isFields(item) && !isBlank(item.id) ? item.id : id;

/** The values a button takes with it, each read as its input's kind. */
function gather(
  terminal: StoredTerminal,
  inputs: ReadonlyArray<TerminalInput>,
  act: Extract<TerminalAct, { act: "tap" }>,
  button: TerminalButton,
  context: ActContext,
): { values: DataFields; secrets: Array<{ input: string; value: string }> } | { problems: InputProblem[] } {
  const scope = scopeOf(terminal);
  const values: DataFields = {};
  const secrets: Array<{ input: string; value: string }> = [];
  const problems: InputProblem[] = [];
  for (const input of inputs) {
    if (input.kind === "secret") {
      const typed = act.secrets?.[input.id];
      if (typed) {
        secrets.push({ input: input.id, value: typed });
        if (context.references?.[input.id]) values[input.id] = context.references[input.id];
      } else if (input.required && !button.skip_inputs) problems.push({ input: input.id, problem: "This is needed." });
      continue;
    }
    const start = typeof input.initial === "string" ? fillValue(input.initial, scope) : input.initial;
    const given = act.inputs && Object.hasOwn(act.inputs, input.id) ? act.inputs[input.id] : terminal.document.layers ? terminal.state?.[input.bind!] : start;
    if (isBlank(given)) {
      if (input.required && !button.skip_inputs) problems.push({ input: input.id, problem: "This is needed." });
      continue;
    }
    const read = readValue(input, given, context.knownFile);
    if ("value" in read) values[input.id] = read.value;
    else if (!button.skip_inputs) problems.push({ input: input.id, problem: read.problem });
  }
  return problems.length ? { problems } : { values, secrets };
}

/** Whether something the button shows or uses has changed since the person saw it. */
function differs(terminal: StoredTerminal, tab: string, item: string | undefined, context: ActContext): boolean {
  if (context.revision >= terminal.revision) return false;
  if (context.revision < terminal.changes_from) return true;
  const own = context.by.id === undefined ? undefined : `person:${context.by.id}`;
  return terminal.changes.some((change) => change.revision > context.revision && change.by !== own && !context.mine?.has(change.revision) && change.places.some((place) =>
    item === undefined ? place === "*" || place === tab || place.startsWith(`${tab}/`) : place === `${tab}/${item}`));
}

// ─── What a full screen reports ───────────────────────────────────────────────

function set(terminal: StoredTerminal, key: string, given: Data, context: ActContext): Step | Refused {
  const scope = scopeOf(terminal);
  const write = (value: Data) => done(terminal, { state: { ...terminal.state, [key]: value } });
  for (const layer of terminal.document.layers ?? []) {
    if (!offered(terminal, layer, scope)) continue;
    const input = visible(layer, scope).find((one) => one.bind === key);
    if (input) {
      if (isBlank(given)) return write(null);
      const read = readValue(input, given, context.knownFile);
      return "value" in read ? write(read.value) : refused("invalid", [{ input: input.id, problem: read.problem }]);
    }
    if (layer.selected === key && layer.list) {
      if (isBlank(given)) return write(null);
      const chosen = itemsOf(layer.list, scope).find((one) => same(one.id, given));
      return chosen ? write(idOf(chosen.item, chosen.id)) : notOffered(terminal, context);
    }
  }
  const { background } = terminal.document;
  const role = Object.entries(background?.bind ?? {}).find(([name, bound]) => bound === key && name in REPORTED)?.[0];
  if (!role) return notOffered(terminal, context);
  const value = isBlank(given) ? null : reported(role, given, background!, scope);
  return value === undefined ? notOffered(terminal, context) : write(value);
}

/** What a background reports as the person uses it, and the field of its event that holds it. */
const REPORTED: Readonly<Record<string, string>> = { selected: "id", viewport: "viewport", index: "index" };

function reported(role: string, given: Data, background: TerminalBackground, scope: Scope): Data | undefined {
  const entries = (name: string) => {
    const bound = background.bind?.[name];
    const value = bound === undefined ? undefined : scope[bound];
    return Array.isArray(value) ? value as Data[] : undefined;
  };
  if (role === "selected") {
    const pins = entries("pins");
    if (!pins) return typeof given === "string" || typeof given === "number" ? given : undefined;
    const pin = pins.find((entry) => isFields(entry) && same(entry.id, given));
    return isFields(pin) ? pin.id : undefined;
  }
  if (role === "index") {
    const index = Number(given);
    return Number.isInteger(index) && index >= 0 && index < (entries("images")?.length ?? Infinity) ? index : undefined;
  }
  if (!isFields(given) || !isFields(given.center) || !Number.isFinite(given.zoom)) return undefined;
  const { lat, lng } = given.center;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { center: { lat, lng }, zoom: given.zoom } : undefined;
}

/** Something the background raised: a pin was tapped, the map was moved and searched. */
function raise(terminal: StoredTerminal, event: string, data: DataFields, context: ActContext): Step | Refused {
  const { background } = terminal.document;
  const operations: TerminalOperation[] | undefined = background?.on && Object.hasOwn(background.on, event) ? background.on[event] : undefined;
  if (!background) return notOffered(terminal, context);
  const scope = scopeOf(terminal);
  let state = terminal.state ?? {};
  const known: DataFields = {};
  for (const [role, field] of Object.entries(REPORTED)) {
    if (data[field] === undefined) continue;
    const value = reported(role, data[field], background, scope);
    if (value === undefined) return notOffered(terminal, context);
    known[field] = value;
    const key = background.bind?.[role];
    if (key !== undefined) state = { ...state, [key]: value };
  }
  if (!operations && state === terminal.state) return notOffered(terminal, context);
  // An application's own background can report more. A map or a photo can't.
  const $event = background.type.includes(":") ? { ...data, ...known } : known;
  return done(terminal, runOperations(operations ?? [], { state, stack: terminal.stack ?? [] }, (next) => scopeOf(terminal, next), { $event }));
}

// ─── Settling ─────────────────────────────────────────────────────────────────

/** Whether the answers so far settle the terminal. */
export function settles(terminal: Pick<StoredTerminal, "document" | "state" | "rows" | "data" | "answers">): boolean {
  if (!terminal.answers.length) return false;
  if (terminal.document.layers || terminal.document.mode !== "multi") return true;
  const scope = scopeOf(terminal);
  return (terminal.document.tabs ?? []).every((tab) =>
    terminal.answers.some((answer) => answer.tab === tab.id) || !holds(tab.when, scope) || !tab.buttons?.some((button) => decides(button) && holds(button.when, scope)));
}

/**
 * The state without the places people shared: none of them outlives the
 * terminal. One that was part of the answer from `kept` stays in that answer.
 */
export function withoutPlaces(terminal: Pick<StoredTerminal, "document">, state: DataFields, kept?: string): DataFields {
  const places = (terminal.document.layers ?? []).filter((layer) => layer.id !== kept).flatMap((layer) => layer.inputs ?? []).filter((input) => input.kind === "location").map((input) => input.bind!);
  const stay = (terminal.document.layers ?? []).filter((layer) => layer.id === kept).flatMap((layer) => layer.inputs ?? []).map((input) => input.bind);
  const gone = places.filter((key) => !stay.includes(key));
  return gone.length ? Object.fromEntries(Object.entries(state).filter(([key]) => !gone.includes(key))) : state;
}
