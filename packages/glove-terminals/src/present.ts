// What a reader is given of a terminal.
//
// A card is given finished: every hole filled, whatever a `when` hides left
// out, and nothing in it that says how it works. A full screen keeps its holes
// and the operations a client runs itself, and any full screen can also be
// given as a card.

import { httpsAddress } from "./address";
import type {
  Data, DataFields, TerminalAction, TerminalButton, TerminalDocument, TerminalFact, TerminalImage, TerminalInput, TerminalItem,
  TerminalLayer, TerminalList, TerminalOperation, TerminalPanel, TerminalTab,
} from "./document";
import { isFields, pick } from "./objects";
import { fillData, fillText, fillValue, fillWrite, firstName, holds, holesIn, mapHoles, writeOut, type Scope } from "./path";
import { personOf, type RecordedAnswer, type StoredTerminal, type TerminalAnswer, type TerminalObject, type TerminalReader } from "./terminal";

/** The host's own sentence for what an action will do. Undefined leaves it to the default one. */
export type DescribeAction = (action: TerminalAction, terminal: StoredTerminal) => string | undefined;

export interface PresentOptions {
  readonly describe?: DescribeAction;
  /** Where a stored file can be opened. */
  readonly fileUrl?: (file: string, terminal: StoredTerminal) => string;
  /** Whether a picture may be loaded from an address that only a value gave. */
  readonly allowsPicture?: (url: URL) => boolean;
}

/** The names that stand for something in a terminal, with their values as they are now. */
export function scopeOf(terminal: Pick<StoredTerminal, "state" | "rows" | "data">, state: DataFields | undefined = terminal.state): Scope {
  return { ...state, ...terminal.rows, ...(terminal.data ? { $data: terminal.data } : {}) };
}

/** The tabs of a card, or the layers of a full screen. */
export function panelsOf(document: TerminalDocument): ReadonlyArray<TerminalTab | TerminalLayer> {
  return document.layers ?? document.tabs ?? [];
}

export interface ListedItem {
  readonly id: string;
  readonly index: number;
  readonly item: Data;
}

/** The items of a list as they are now, each with the id people's taps name it by. */
export function itemsOf(list: TerminalList, scope: Scope): ListedItem[] {
  const items = list.from === undefined ? list.items ?? [] : scope[list.from];
  if (!Array.isArray(items)) return [];
  return items.map((item: Data, index) => {
    const id = isFields(item) && Object.hasOwn(item, "id") ? item.id : undefined;
    return { id: id === undefined || id === null || id === "" ? String(index) : String(id), index, item: isFields(item) ? item : { title: writeOut(item) } };
  });
}

/** Whether pressing it gives the answer. */
export function decides(button: TerminalButton): boolean {
  return !button.on_tap || button.on_tap.some((operation) => operation.op === "decide");
}

export function writes(button: TerminalButton): boolean {
  return button.on_tap?.some((operation) => operation.op === "write") ?? false;
}

/** Whether a layer has a place on a card: something to go through, or a way to answer. */
export function onCard(layer: TerminalPanel): boolean {
  return Boolean(layer.list) || (layer.buttons ?? []).some((button) => decides(button) || writes(button) || button.on_tap?.some((operation) => operation.op === "emit"));
}

/** An action with its live values filled in. An input the person still has to give stands as its label in brackets. */
export function plannedAction(action: TerminalAction, scope: Scope, inputs: ReadonlyArray<TerminalInput>, given?: DataFields): TerminalAction {
  const values = given ?? Object.fromEntries(inputs.map((input) => [input.id, `[${fillText(input.label, scope)}]`]));
  const input = action.input && fillData(action.input, { ...scope, $inputs: values }) as DataFields;
  return { tool: action.tool, ...(input ? { input } : {}), ...(action.account ? { account: action.account } : {}) };
}

/** What a host says of an action when the application has no words of its own for the tool. */
export function describeAction(action: TerminalAction): string {
  const input = Object.entries(action.input ?? {}).map(([name, value]) => `${name}: ${writeOut(value)}`).join(", ");
  return `Runs ${action.tool}${action.account ? ` as ${action.account}` : ""}${input ? ` with ${input}` : ""}.`;
}

// ─── A card ───────────────────────────────────────────────────────────────────

interface Presenting {
  readonly terminal: StoredTerminal;
  readonly reader: TerminalReader;
  readonly options: PresentOptions;
  readonly scope: Scope;
}

/** The terminal as a finished card. */
export function presentCard(terminal: StoredTerminal, reader: TerminalReader, options: PresentOptions = {}): TerminalDocument {
  const { document } = terminal;
  const p: Presenting = { terminal, reader, options, scope: scopeOf(terminal) };
  const panels = document.layers ? document.layers.filter(onCard) : document.tabs ?? [];
  const head = outline(document, p.scope);
  return {
    ...head,
    ...(document.layers ? {} : pick(document, ["mode", "layout"])),
    tabs: panels.filter((panel) => holds(panel.when, p.scope)).map((panel) => ({
      ...cardPanel(panel, p),
      label: fillText("label" in panel ? panel.label : (panel as TerminalLayer).title ?? "", p.scope) || head.title,
    })),
  };
}

function outline(document: TerminalDocument, scope: Scope): TerminalDocument {
  const prompt = document.prompt && fillText(document.prompt, scope);
  return { title: fillText(document.title, scope), ...(prompt ? { prompt } : {}), ...pick(document, ["lang"]) };
}

function cardPanel(panel: TerminalTab | TerminalLayer, p: Presenting): TerminalPanel {
  const { scope } = p;
  const layer = p.terminal.document.layers !== undefined;
  const headline = panel.headline && filledTexts(panel.headline, ["value", "caption"], scope);
  const facts = panel.facts && cardFacts(panel.facts, scope);
  const images = panel.images && cardImages(panel.images, p);
  const inputs = panel.inputs?.filter((input) => holds(input.when, scope)).map((input) => cardInput(input, scope, layer ? p.terminal.state : undefined));
  const buttons = panel.buttons && cardButtons(panel.buttons, p, panel, scope);
  const list = panel.list && holds(panel.list.when, scope) ? cardList(panel.list, p, panel) : undefined;
  const source = panel.source && cardSource(panel.source, scope);
  return {
    id: panel.id,
    ...marks(panel, scope),
    ...(headline?.value || headline?.caption ? { headline: { ...headline, ...pick(panel.headline!, ["kind", "tone"]) } } : {}),
    ...lines(panel, scope),
    ...(facts?.length ? { facts } : {}),
    ...(images?.length ? { images } : {}),
    ...(panel.files?.length ? { files: panel.files.map((file) => opened(file, p)) } : {}),
    ...(list ? { list } : {}),
    ...(source ? { source } : {}),
    ...(inputs?.length ? { inputs } : {}),
    ...(buttons?.length ? { buttons } : {}),
  };
}

function lines(panel: TerminalPanel, scope: Scope): Pick<TerminalPanel, "summary" | "content"> {
  const summary = panel.summary && fillText(panel.summary, scope).trim();
  const content = panel.content && fillLines(panel.content, scope);
  return { ...(summary ? { summary } : {}), ...(content?.trim() ? { content } : {}) };
}

/** Fill a text of several lines. A line that was only holes and comes out empty goes. */
function fillLines(text: string, scope: Scope): string {
  return text.split("\n").flatMap((line) => {
    const filled = fillText(line, scope);
    return filled !== line && !/[\p{L}\p{N}]/u.test(filled) ? [] : [filled];
  }).join("\n");
}

function cardFacts(facts: ReadonlyArray<TerminalFact>, scope: Scope): TerminalFact[] {
  return facts.filter((fact) => holds(fact.when, scope)).flatMap((fact) => {
    const { name, value } = filledTexts(fact, ["name", "value"], scope);
    // A name with nothing after it says less than no fact.
    if (!value?.trim()) return [];
    const kind = fact.kind === "link" && !httpsAddress(value) ? undefined : fact.kind;
    return [{ ...(name ? { name } : {}), value, ...(kind ? { kind } : {}), ...marks(fact, scope) }];
  });
}

function cardImages(images: ReadonlyArray<TerminalImage>, p: Presenting): TerminalImage[] {
  return images.filter((image) => holds(image.when, p.scope)).flatMap((image): TerminalImage[] => {
    const alt = image.alt && fillText(image.alt, p.scope);
    if (image.file) return [{ ...opened({ file: image.file }, p), ...(alt ? { alt } : {}) }];
    const url = pictureAddress(image.url, p.scope, p);
    return url ? [{ url, ...(alt ? { alt } : {}) }] : [];
  });
}

/** A picture's address once it is filled. One that only a value gave gets the same check as one that was written out. */
function pictureAddress(url: string | undefined, scope: Scope, p: Presenting): string | undefined {
  const address = url === undefined ? undefined : httpsAddress(fillText(url, scope));
  return address && p.options.allowsPicture?.(address) !== false ? address.href : undefined;
}

function opened<T extends { file: string }>(file: T, p: Presenting): T & { url?: string } {
  const url = p.options.fileUrl?.(file.file, p.terminal);
  return url ? { ...file, url } : file;
}

function cardSource(source: NonNullable<TerminalPanel["source"]>, scope: Scope): TerminalPanel["source"] {
  const { url, name, read_at } = filledTexts(source, ["url", "name", "read_at"], scope);
  const address = httpsAddress(url)?.href;
  if (!address && !name) return undefined;
  return { ...(address ? { url: address } : {}), ...(name ? { name } : {}), ...(read_at ? { read_at } : {}) };
}

function cardInput(input: TerminalInput, scope: Scope, state: DataFields | undefined): TerminalInput {
  const { bind, when: _when, initial, options, ...rest } = input;
  const value = state && bind !== undefined ? state[bind] : typeof initial === "string" ? fillValue(initial, scope) : initial;
  return {
    ...rest,
    label: fillText(input.label, scope),
    ...(input.placeholder ? { placeholder: fillText(input.placeholder, scope) } : {}),
    ...(value === undefined || value === null || value === "" ? {} : { initial: value }),
    ...(options ? { options: options.map((option) => ({ ...option, ...filledTexts(option, ["label", "detail"], scope) } as typeof option)) } : {}),
  };
}

function cardButtons(buttons: ReadonlyArray<TerminalButton>, p: Presenting, panel: TerminalPanel, scope: Scope): TerminalButton[] {
  return buttons.filter((button) => holds(button.when, scope)).map((button) => {
    const planned = button.action && plannedAction(button.action, scope, panel.inputs ?? []);
    return {
      ...pick(button, ["id", "style", "quiet", "skip_inputs"]),
      ...marks(button, scope),
      label: fillText(button.label, scope),
      ...(button.confirm ? { confirm: fillText(button.confirm, scope) } : {}),
      ...(planned ? { does: p.options.describe?.(planned, p.terminal) ?? describeAction(planned) } : {}),
      ...allowance(panel.id, button, p.reader),
    } as TerminalButton;
  });
}

/** What the application says about pressing a button, for this reader. */
export function allowance(tab: string, button: TerminalButton, reader: TerminalReader): Pick<TerminalButton, "unavailable" | "needs_sign_in"> {
  const place = `${tab}/${button.id}`;
  const unavailable = reader.unavailable?.[place];
  const signIn = reader.sign_in_for?.some((one) => one === place || (one === "*" && (decides(button) || writes(button))));
  return { ...(unavailable ? { unavailable } : {}), ...(signIn ? { needs_sign_in: true } : {}) };
}

function cardList(list: TerminalList, p: Presenting, panel: TerminalPanel): TerminalList {
  const selects = (panel as TerminalLayer).selected;
  const on_tap: TerminalOperation[] = [...(selects ? [{ op: "set" as const, key: selects }] : []), ...(list.on_tap ?? []).map(named)];
  const chosen = selects ? p.scope[selects] : undefined;
  return {
    items: itemsOf(list, p.scope).map((listed) => ({ ...cardItem(list, listed, p, panel), ...(chosen !== undefined && chosen !== null && String(chosen) === listed.id ? { selected: true } : {}) })),
    // Only that an item can be tapped: the client reports the tap, and the host knows the rest.
    ...(on_tap.length ? { on_tap } : {}),
  };
}

export function itemScope(scope: Scope, listed: ListedItem): Scope {
  return { ...scope, $item: listed.item, $index: listed.index };
}

function cardItem(list: TerminalList, listed: ListedItem, p: Presenting, panel: TerminalPanel): TerminalItem {
  const scope = itemScope(p.scope, listed);
  const own = listed.item as DataFields;
  const drawn = (name: "title" | "detail" | "value" | "badge" | "icon" | "section"): string =>
    (list[name] === undefined ? writeOut(name === "section" ? undefined : Object.hasOwn(own, name) ? own[name] : undefined) : fillText(list[name]!, scope)).trim();
  const image = pictureAddress(list.image ?? (typeof own.image === "string" ? own.image : undefined), scope, p);
  const facts = list.facts ? cardFacts(list.facts, scope) : ownFacts(own.facts);
  const buttons = list.buttons && cardButtons(list.buttons, p, panel, scope);
  const texts = Object.fromEntries((["title", "detail", "value", "badge", "icon", "section"] as const).flatMap((name) => {
    const text = drawn(name);
    return text ? [[name, text]] : [];
  }));
  return { id: listed.id, ...texts, ...(image ? { image } : {}), ...(facts.length ? { facts } : {}), ...(buttons?.length ? { buttons } : {}) };
}

/** Facts that came with the item's own data: only names and values are taken from it. */
function ownFacts(facts: Data): TerminalFact[] {
  if (!Array.isArray(facts)) return [];
  return facts.filter(isFields).flatMap((fact) => {
    const value = writeOut(fact.value).trim();
    return value ? [{ ...(fact.name ? { name: writeOut(fact.name) } : {}), value }] : [];
  });
}

function marks(from: { icon?: string; tone?: string }, scope: Scope): { icon?: string; tone?: string } {
  const icon = from.icon && fillText(from.icon, scope).trim();
  const tone = from.tone && fillText(from.tone, scope).trim();
  return { ...(icon ? { icon } : {}), ...(tone ? { tone } : {}) };
}

function filledTexts<T extends object, K extends keyof T & string>(from: T, names: ReadonlyArray<K>, scope: Scope): Partial<Record<K, string>> {
  const filled: Partial<Record<K, string>> = {};
  for (const name of names) {
    const text = from[name];
    if (typeof text === "string") filled[name] = fillText(text, scope);
  }
  return filled;
}

// ─── A full screen ────────────────────────────────────────────────────────────

/** An operation without what only the host needs: what is written, and what the agent is told. */
function named(operation: TerminalOperation): TerminalOperation {
  if (operation.op === "write") return { op: "write", cache: operation.cache, write: [] };
  if (operation.op === "emit") return { op: "emit", event: operation.event };
  return operation;
}

/**
 * A full screen for a client that draws it. Its holes stay, because the
 * client fills them as the state changes. What a template was given is put
 * under a state key of its own: a value filled in here would be searched for
 * holes by the client, and it may hold somebody's words.
 */
export function presentScreen(terminal: StoredTerminal, reader: TerminalReader, options: PresentOptions = {}): Pick<TerminalObject, "document" | "state" | "rows" | "stack"> {
  const { document, data, rows = {}, state = {} } = terminal;
  let key = "data";
  while (Object.hasOwn(state, key) || Object.hasOwn(rows, key)) key = `_${key}`;
  const scope = scopeOf(terminal);
  const { rows: _rows, state: _state, expires: _expires, version: _version, ...shown } = document;
  const layers = document.layers!.map((layer) => ({
    ...layer,
    ...(layer.files ? { files: layer.files.map((file) => opened(file, { terminal, reader, options, scope })) } : {}),
    ...(layer.images ? { images: layer.images.map((image) => image.file ? opened(image as TerminalImage & { file: string }, { terminal, reader, options, scope }) : image) } : {}),
    ...(layer.buttons ? { buttons: layer.buttons.map((button) => screenButton(button, layer, terminal, reader, options, scope)) } : {}),
    ...(layer.list ? {
      list: {
        ...layer.list,
        ...(layer.list.on_tap ? { on_tap: layer.list.on_tap.map(named) } : {}),
        ...(layer.list.buttons ? { buttons: layer.list.buttons.map((button) => screenButton(button, layer, terminal, reader, options, scope)) } : {}),
      },
    } : {}),
  }));
  const background = document.background && {
    ...document.background,
    ...(document.background.on ? { on: Object.fromEntries(Object.entries(document.background.on).map(([event, operations]) => [event, operations.map(named)])) } : {}),
  };
  const whole = { ...shown, layers, ...(background ? { background } : {}) };
  return {
    document: data ? renameData(whole, key) as unknown as TerminalDocument : whole,
    state: { ...state, ...(data ? { [key]: data } : {}) },
    rows,
    stack: terminal.stack ?? [],
  };
}

function screenButton(button: TerminalButton, layer: TerminalLayer, terminal: StoredTerminal, reader: TerminalReader, options: PresentOptions, scope: Scope): TerminalButton {
  const { action, value: _value, on_tap, ...rest } = button;
  let does: string | undefined;
  if (action) {
    does = options.describe?.(plannedAction(action, scope, layer.inputs ?? []), terminal);
    if (does === undefined) {
      // Its holes stay too, with an input standing as the key it is tied to, so the sentence is always about what is on the screen.
      const tied = Object.fromEntries((layer.inputs ?? []).map((input) => [input.id, input.bind]));
      const input = action.input && mapText(action.input, (text) => mapHoles(text, (path) => {
        const [first, id, ...steps] = path.split(".");
        return first === "$inputs" && id && tied[id] ? [tied[id], ...steps].join(".") : path;
      })) as DataFields;
      does = describeAction({ ...action, ...(input ? { input } : {}) });
    }
  }
  return { ...rest, ...(on_tap ? { on_tap: on_tap.map(named) } : {}), ...(does ? { does } : {}), ...allowance(layer.id, button, reader) };
}

function mapText(value: Data, change: (text: string) => string): Data {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((entry) => mapText(entry, change));
  if (isFields(value)) return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, mapText(field, change)]));
  return value;
}

/** Read `$data` from a state key instead, in holes and in the paths of conditions. */
function renameData(value: Data, key: string): Data {
  const rename = (path: string) => firstName(path) === "$data" ? `${key}${path.slice("$data".length)}` : path;
  if (typeof value === "string") return mapHoles(value, rename);
  if (Array.isArray(value)) return value.map((entry) => renameData(entry, key));
  if (!isFields(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([name, field]) =>
    [name, (name === "path" || name === "exists") && typeof field === "string" && !holesIn(field).length ? rename(field) : renameData(field, key)]));
}

// ─── The object ───────────────────────────────────────────────────────────────

export interface ObjectOptions extends PresentOptions {
  /** The terminal's address. */
  readonly url: string;
  readonly agent: { readonly name?: string; readonly works_for?: string };
  /** Whether files can be sent here. */
  readonly takesFiles?: boolean;
}

/** What a host sends one reader. */
export function presentTerminal(terminal: StoredTerminal, reader: TerminalReader, options: ObjectOptions): TerminalObject {
  const { url } = options;
  const open = terminal.status === "open";
  const answers = terminal.answers.map((answer) => presentAnswer(answer, reader));
  const base = {
    version: 1 as const, id: terminal.id, url, status: terminal.status, revision: terminal.revision, expires_at: terminal.expires_at,
    agent: options.agent, access: reader.access,
  };
  if (reader.access === "sign_in" || reader.access === "none") {
    return { ...base, document: { title: reader.access === "none" ? "" : previewText(terminal, terminal.document.title) }, answers: [], links: {}, ...(reader.sign_in_url ? { sign_in_url: reader.sign_in_url } : {}) };
  }
  const acts = reader.access === "full" && open;
  const links = {
    ...(acts ? { acts: `${url}/acts` } : {}),
    ...(open ? { stream: `${url}/stream` } : {}),
    ...(acts && options.takesFiles && asksForFile(terminal.document) ? { files: `${url}/files` } : {}),
  };
  const shown = terminal.document.layers && !reader.card
    ? presentScreen(terminal, reader, options)
    : { document: presentCard(terminal, reader, options) };
  return { ...base, ...shown, document: reader.access === "reduced" ? withoutControls(shown.document) : shown.document, answers, links };
}

function asksForFile(document: TerminalDocument): boolean {
  return panelsOf(document).some((panel) => panel.inputs?.some((input) => input.kind === "file"));
}

/** An answer as people see it. References and the call behind an action are the host's; what was filled in is for those with full access. */
function presentAnswer(answer: RecordedAnswer, reader: TerminalReader): TerminalAnswer {
  const { inputs, value, state: _state, secrets, action, call: _call, ...rest } = answer;
  const full = reader.access === "full";
  // What a tool gave back is the owner's to read, or the person's who pressed.
  const theirs = !personOf(reader).outside || (answer.by.id !== undefined && answer.by.id === reader.by?.id);
  // Words are for people. Data a tool gave back is for the agent.
  const note = theirs && action?.note && !/^[[{]/.test(action.note) ? action.note : undefined;
  return {
    ...rest,
    inputs: full ? inputs : {},
    ...(full && value !== undefined ? { value } : {}),
    ...(full && secrets ? { secrets: secrets.map(({ input }) => ({ input })) } : {}),
    ...(action ? { action: { state: action.state, ...(note ? { note } : {}) } } : {}),
  };
}

function withoutControls(document: TerminalDocument): TerminalDocument {
  const quiet = <T extends TerminalPanel>({ inputs: _inputs, buttons: _buttons, list, ...rest }: T): T => {
    if (!list) return rest as T;
    const { buttons: _each, on_tap: _tap, items, ...drawn } = list;
    return { ...rest, list: { ...drawn, ...(items ? { items: items.map(({ buttons: _own, ...item }) => item as TerminalItem) } : {}) } } as unknown as T;
  };
  return { ...document, ...(document.tabs ? { tabs: document.tabs.map(quiet) } : {}), ...(document.layers ? { layers: document.layers.map(quiet) } : {}) };
}

/**
 * Text for a preview, which chat apps keep and anybody sees: without what a
 * live value would fill, since that goes out of date.
 */
export function previewText(terminal: Pick<StoredTerminal, "state" | "rows" | "data">, text: string): string {
  const live = Object.keys({ ...terminal.state, ...terminal.rows }).map((name) => [name, null] as const);
  return fillText(text, { ...Object.fromEntries(live), ...(terminal.data ? { $data: terminal.data } : {}) }).replace(/\s+/g, " ").trim();
}

// ─── What changed ─────────────────────────────────────────────────────────────

/**
 * What every place shows and uses, by place: the title and prompt under `*`,
 * a tab or layer under its id, and each of its items under `tab/item`.
 */
function contents(terminal: StoredTerminal): Map<string, string> {
  const reader: TerminalReader = { access: "full", card: true };
  const p: Presenting = { terminal, reader, options: {}, scope: scopeOf(terminal) };
  const places = new Map([["*", JSON.stringify(outline(terminal.document, p.scope))]]);
  for (const panel of panelsOf(terminal.document)) {
    if (!holds(panel.when, p.scope)) continue;
    const { list: _list, inputs, ...frame } = cardPanel(panel, p);
    const label = fillText(("label" in panel ? panel.label : (panel as TerminalLayer).title) ?? "", p.scope);
    // What people have typed so far isn't something they were shown.
    const asked = inputs?.map(({ initial: _initial, ...input }) => input);
    places.set(panel.id, JSON.stringify([label, frame, asked, (panel.buttons ?? []).map((button) => used(button, p.scope))]));
    if (!panel.list || !holds(panel.list.when, p.scope)) continue;
    for (const listed of itemsOf(panel.list, p.scope)) {
      const scope = itemScope(p.scope, listed);
      places.set(`${panel.id}/${listed.id}`, JSON.stringify([cardItem(panel.list, listed, p, panel), (panel.list.buttons ?? []).map((button) => used(button, scope))]));
    }
  }
  return places;
}

/** What pressing a button would use, apart from what the person gives with it. */
function used(button: TerminalButton, scope: Scope): Data {
  return [
    typeof button.value === "string" ? fillValue(button.value, scope) : fillData(button.value, scope),
    button.action && plannedAction(button.action, scope, []),
    button.on_tap?.map((operation) => operation.op === "write" ? fillWrite(operation.write, scope) : operation.op),
  ];
}

/** The places that show or use something else now than before. */
export function changedPlaces(before: StoredTerminal, after: StoredTerminal): string[] {
  const [was, is] = [contents(before), contents(after)];
  return [...new Set([...was.keys(), ...is.keys()])].filter((place) => was.get(place) !== is.get(place));
}
