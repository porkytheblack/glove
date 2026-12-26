// What a host checks before it opens or changes a terminal.
//
// A document that can't work is refused with the place and the reason.
// Anything smaller is left out and reported, and the terminal opens without it.

import type {
  Data, DataFields, TerminalBackground, TerminalButton, TerminalCondition, TerminalDocument, TerminalDraft, TerminalFact, TerminalImage,
  TerminalInput, TerminalItem, TerminalLayer, TerminalList, TerminalOperation, TerminalPanel, TerminalProblem, TerminalTab,
} from "./document";
import { TERMINAL_VERSION } from "./document";
import { expiryTime } from "./expiry";
import { isFields, pick } from "./objects";
import { firstName, holesIn, holesInData, isPath, keySteps, pathsOf } from "./path";
import { INPUT_KINDS, isBlank, readValue } from "./values";

/** The most a host may be asked to take: 256 KiB, as JSON in UTF-8. */
export const DOCUMENT_BYTES = 256 * 1024;

/** The names a cache's design gives things, as far as a document can refer to them. */
export interface CacheNames {
  readonly tables: Readonly<Record<string, unknown>>;
  readonly queries?: Readonly<Record<string, { readonly args?: Readonly<Record<string, unknown>> }>>;
}

/** What a document can be checked against. Each thing left out is something the host doesn't have. */
export interface DocumentHost {
  readonly now?: Date;
  /** The largest document it takes. Never less than {@link DOCUMENT_BYTES}. */
  readonly maxBytes?: number;
  readonly hasTool?: (name: string) => boolean;
  /** Whether a tool can be used as this account. */
  readonly hasAccount?: (tool: string, account: string) => boolean;
  /** The caches the agent has, by name. */
  readonly caches?: ReadonlyMap<string, CacheNames>;
  readonly keepsSecrets?: boolean;
  /** It can take files from people, and hand out stored ones. */
  readonly keepsFiles?: boolean;
  readonly hasIcon?: (name: string) => boolean;
  /** Whether a picture may be loaded from this `https` address. */
  readonly allowsPicture?: (url: URL) => boolean;
  /** Backgrounds of the application's own, such as `acme:floor-plan`. */
  readonly backgrounds?: ReadonlyArray<string>;
  /** `$data` was given, by a template. */
  readonly hasData?: boolean;
}

export type CheckedDocument =
  | { readonly ok: true; readonly document: TerminalDocument; readonly leftOut: ReadonlyArray<TerminalProblem> }
  | { readonly ok: false; readonly problems: ReadonlyArray<TerminalProblem>; readonly leftOut: ReadonlyArray<TerminalProblem> };

/** Check a draft in which every change and template has been merged. */
export function checkDocument(draft: TerminalDraft, host: DocumentHost = {}): CheckedDocument {
  return new Checker(draft, host).check();
}

/** The caches a draft uses, so their designs can be fetched before the check. */
export function cachesIn(value: Data): Set<string> {
  const found = new Set<string>();
  const visit = (part: Data): void => {
    if (Array.isArray(part)) part.forEach(visit);
    else if (isFields(part)) {
      if (typeof part.cache === "string") found.add(part.cache);
      Object.values(part).forEach(visit);
    }
  };
  visit(value);
  return found;
}

const TONES: ReadonlySet<string> = new Set(["accent", "positive", "negative", "warning", "info", "muted"]);
const HEX_COLOUR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const ONE_EMOJI = /^(?:\p{RI}\p{RI}|\p{Emoji}(?:\p{EMod}|\uFE0F\u20E3?)?(?:\u200D\p{Emoji}(?:\p{EMod}|\uFE0F)?)*)$/u;
const NAME = /^[A-Za-z0-9_-]+$/;

const BACKGROUNDS: Record<string, { reads: string[]; writes: string[]; needs?: string; events: string[] }> = {
  map: { reads: ["pins", "routes"], writes: ["selected", "viewport"], needs: "pins", events: ["select", "search_area"] },
  photo: { reads: ["images"], writes: ["index"], events: ["change"] },
  plain: { reads: [], writes: [], events: [] },
};

/** Where an operation stands, which decides what it may do. */
type Place = "button" | "item-button" | "item" | "background";

export function isEmoji(text: string): boolean {
  return ONE_EMOJI.test(text) && !/^[\d#*]$/.test(text);
}

export function httpsAddress(text: string | undefined): URL | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password ? url : undefined;
  } catch {
    return undefined;
  }
}

class Checker {
  private readonly problems: TerminalProblem[] = [];
  private readonly leftOut: TerminalProblem[] = [];
  private readonly state: DataFields;
  private readonly layerIds: ReadonlySet<string>;
  /** Names that stand for something anywhere in the document. */
  private readonly names: ReadonlySet<string>;

  constructor(private readonly draft: TerminalDraft, private readonly host: DocumentHost) {
    this.state = this.readState(draft.state);
    this.layerIds = new Set(list(draft.layers).map((layer) => String(layer.id)));
    this.names = new Set([...Object.keys(this.state), ...Object.keys(isFields(draft.rows) ? draft.rows : {}), ...(host.hasData ? ["$data"] : [])]);
  }

  check(): CheckedDocument {
    const { draft } = this;
    if (isBlank(draft.title)) this.refuse("title", "Every terminal needs a title: the question in a few words.");
    if (draft.version !== undefined && draft.version !== TERMINAL_VERSION) this.refuse("version", `Only version ${TERMINAL_VERSION} is read here.`);
    const full = draft.layers !== undefined;
    if (full && draft.tabs !== undefined) this.refuse("", "A terminal has tabs or layers, not both. Tabs make a card, and layers fill the screen.");
    else if (!full && !list(draft.tabs).length) this.refuse("tabs", "A card needs at least one tab.");
    else if (full && !list(draft.layers).length) this.refuse("layers", "A full screen needs at least one layer.");

    const document: TerminalDocument = { title: String(draft.title ?? "") };
    copy(document, draft, ["prompt", "lang", "expires", "layout"]);
    if (document.lang && !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(document.lang)) this.leave("lang", `"${document.lang}" is no language tag, such as en or sw.`, () => { delete document.lang; });
    if (document.expires) this.checkExpiry(document);
    if (isFields(draft.rows)) document.rows = this.rows(draft.rows);
    this.texts("", document, ["title", "prompt"]);

    if (full) {
      if (draft.mode === "multi") this.leave("mode", "A full screen settles when a button decides, so it has no multi mode.");
      document.state = this.state;
      document.layers = list(draft.layers).map((layer, index) => this.layer(layer as unknown as TerminalLayer, `layers[${index}]`));
      const background = this.background(draft.background);
      if (background) document.background = background;
      document.stack = this.stack(draft.stack, document.layers);
      if (isFields(draft.door)) document.door = this.kept(draft.door, "door", ["line", "icon", "open"]);
    } else {
      copy(document, draft, ["mode"]);
      if (Object.keys(this.state).length) document.state = this.state;
      document.tabs = list(draft.tabs).map((tab, index) => this.tab(tab as unknown as TerminalTab, `tabs[${index}]`));
      for (const name of ["background", "stack", "door"]) if (draft[name] !== undefined) this.leave(name, "Only a full screen has this.");
    }

    const most = Math.max(DOCUMENT_BYTES, this.host.maxBytes ?? 0);
    const bytes = new TextEncoder().encode(JSON.stringify(document)).length;
    if (bytes > most) this.refuse("", `It is ${Math.ceil(bytes / 1024)} KiB, and this host takes up to ${Math.floor(most / 1024)}.`);
    return this.problems.length ? { ok: false, problems: this.problems, leftOut: this.leftOut } : { ok: true, document, leftOut: this.leftOut };
  }

  // ─── The document's own fields ─────────────────────────────────────────────

  private readState(state: Data): DataFields {
    const kept: DataFields = {};
    for (const [key, value] of Object.entries(isFields(state) ? state : {})) {
      if (NAME.test(key)) kept[key] = value;
      else this.leave(`state.${key}`, "A key takes letters, digits, - and _.");
    }
    return kept;
  }

  private checkExpiry(document: TerminalDocument): void {
    const now = this.host.now ?? new Date();
    const time = expiryTime(document.expires!, now);
    if (time && time > now) return;
    this.leave("expires", time ? "That moment has passed, so it stays open for 3 days." : "This takes a time such as 90m, 12h or 3d, or a moment with its time zone. It stays open for 3 days.", () => { delete document.expires; });
  }

  private rows(rows: DataFields): TerminalDocument["rows"] {
    const kept: NonNullable<TerminalDocument["rows"]> = {};
    for (const [name, value] of Object.entries(rows)) {
      const at = `rows.${name}`;
      const { cache, query, args } = value as { cache?: string; query?: string; args?: DataFields };
      if (!NAME.test(name)) this.refuse(at, "A name takes letters, digits, - and _.");
      if (Object.hasOwn(this.state, name)) this.refuse(at, `The state has a key named "${name}" too.`);
      const design = this.cache(cache, `${at}.cache`);
      if (!query) this.refuse(`${at}.query`, "Rows come from a query the cache has saved. Name it.");
      else if (design && !Object.hasOwn(design.queries ?? {}, query)) this.refuse(`${at}.query`, `The cache "${cache}" has no query "${query}".${known(Object.keys(design.queries ?? {}))}`);
      this.holes(args, `${at}.args`, []);
      if (cache && query) kept[name] = { cache, query, ...(args ? { args } : {}) };
    }
    return kept;
  }

  private cache(name: string | undefined, at: string): CacheNames | undefined {
    if (!name) { this.refuse(at, "Name the cache."); return undefined; }
    const design = this.host.caches?.get(name);
    if (!design) this.refuse(at, this.host.caches ? `There is no cache "${name}".${known([...this.host.caches.keys()])}` : "There are no caches here.");
    return design;
  }

  private stack(given: Data, layers: ReadonlyArray<TerminalLayer>): string[] {
    if (Array.isArray(given)) {
      given.forEach((id, index) => { if (!this.layerIds.has(String(id))) this.refuse(`stack[${index}]`, `There is no layer "${id}".`); });
      return given.map(String);
    }
    const [first] = layers;
    return first && (first.kind === undefined || first.kind === "rail" || first.kind === "sheet") ? [first.id] : [];
  }

  private background(given: Data): TerminalBackground | undefined {
    if (!isFields(given)) return undefined;
    const { type = "plain", props, bind, on } = given as { type?: string; props?: DataFields; bind?: Record<string, string>; on?: Record<string, TerminalOperation[]> };
    const known = Object.hasOwn(BACKGROUNDS, type) ? BACKGROUNDS[type] : undefined;
    if (!known && !this.host.backgrounds?.includes(type)) return this.leave("background", `There is no background "${type}" here.`);
    const kept: TerminalBackground = { type, ...(props ? { props } : {}) };
    for (const [role, key] of Object.entries(bind ?? {})) {
      const at = `background.bind.${role}`;
      if (known && ![...known.reads, ...known.writes].includes(role)) this.leave(at, `A ${type} has no "${role}".`);
      else if (!Object.hasOwn(this.state, key) && !this.names.has(key)) this.refuse(at, `There is no key "${key}".`);
      else if (known?.writes.includes(role) && !Object.hasOwn(this.state, key)) this.refuse(at, `"${key}" holds rows of a cache, and the ${type} has to write to it. Bind this to a state key.`);
      else (kept.bind ??= {})[role] = key;
    }
    if (known?.needs && !kept.bind?.[known.needs]) return this.leave("background", `A ${type} needs "${known.needs}" in its bind.`);
    for (const [event, operations] of Object.entries(on ?? {})) {
      const at = `background.on.${event}`;
      if (known && !known.events.includes(event)) this.leave(at, `A ${type} raises ${known.events.join(" and ") || "no events"}.`);
      else (kept.on ??= {})[event] = this.operations(operations, at, "background", ["$event"]);
    }
    return kept;
  }

  // ─── Tabs and layers ───────────────────────────────────────────────────────

  private tab(tab: TerminalTab, at: string): TerminalTab {
    if (isBlank(tab.label)) this.refuse(`${at}.label`, "Every tab needs a label.");
    return { ...this.panel(tab, at), label: String(tab.label ?? "") };
  }

  private layer(layer: TerminalLayer, at: string): TerminalLayer {
    const kept: TerminalLayer = { ...this.panel(layer, at), ...pick(layer, ["kind", "title"]) };
    this.texts(at, kept, ["title"]);
    if (layer.selected !== undefined) {
      if (!Object.hasOwn(this.state, layer.selected)) this.refuse(`${at}.selected`, `The state has no key "${layer.selected}".`);
      kept.selected = layer.selected;
    }
    return kept;
  }

  private panel(panel: TerminalPanel, at: string): TerminalPanel {
    const kept: TerminalPanel = { id: panel.id, ...pick(panel, ["summary", "content"]) };
    this.mark(panel, kept, at);
    this.texts(at, kept, ["summary", "content"]);
    if (panel.headline) {
      kept.headline = this.kept(panel.headline, `${at}.headline`, ["value", "caption", "kind", "tone"]);
      this.texts(`${at}.headline`, kept.headline, ["value", "caption"]);
    }
    if (panel.facts) kept.facts = this.facts(panel.facts, `${at}.facts`);
    if (panel.images) kept.images = panel.images.map((image, index) => this.image(image, `${at}.images[${index}]`)).filter(present);
    if (panel.files) kept.files = panel.files.flatMap((file, index) => {
      if (file.file && this.host.keepsFiles) return [pick(file, ["file", "name"]) as typeof file];
      this.leave(`${at}.files[${index}]`, file.file ? "Stored files can't be opened here." : "A document to open is a stored file.");
      return [];
    });
    if (panel.source) {
      kept.source = pick(panel.source, ["url", "name", "read_at"]);
      if (kept.source.url && !holesIn(kept.source.url).length && !httpsAddress(kept.source.url)) this.leave(`${at}.source.url`, "Only https addresses can be opened.", () => { delete kept.source!.url; });
    }
    const inputs = list(panel.inputs).map((input, index) => this.input(input as unknown as TerminalInput, `${at}.inputs[${index}]`)).filter(present);
    if (inputs.length) kept.inputs = inputs;
    const buttons = list(panel.buttons).map((button, index) => this.button(button as unknown as TerminalButton, `${at}.buttons[${index}]`, "button", inputs));
    if (buttons.length) kept.buttons = buttons;
    if (panel.list) kept.list = this.list(panel.list, `${at}.list`);
    return kept;
  }

  private facts(facts: ReadonlyArray<TerminalFact>, at: string, names: ReadonlyArray<string> = []): TerminalFact[] {
    return facts.map((fact, index) => {
      const place = `${at}[${index}]`;
      const kept: TerminalFact = pick(fact, ["name", "value", "kind"]);
      if (kept.kind === "link" && !holesIn(kept.value ?? "").length && !httpsAddress(kept.value)) this.leave(`${place}.kind`, "Only https addresses can be opened, so this is shown as text.", () => { delete kept.kind; });
      this.mark(fact, kept, place, names);
      this.texts(place, kept, ["name", "value"], names);
      return kept;
    });
  }

  private image(image: TerminalImage, at: string): TerminalImage | undefined {
    const kept: TerminalImage = pick(image, ["url", "file", "alt"]);
    this.condition(image.when, `${at}.when`, [], kept);
    if (kept.file) return this.host.keepsFiles ? kept : this.leave(at, "Stored files can't be shown here.");
    const problem = this.pictureProblem(kept.url);
    return problem ? this.leave(at, problem) : kept;
  }

  /** Why a picture can't be used. An address with a hole in it is looked at again once it is filled. */
  private pictureProblem(url: string | undefined): string | undefined {
    if (url && holesIn(url).length) return undefined;
    const address = httpsAddress(url);
    if (!address) return "A picture needs an https address.";
    return this.host.allowsPicture?.(address) === false ? `Pictures from ${address.hostname} are not shown here.` : undefined;
  }

  private input(input: TerminalInput, at: string): TerminalInput | undefined {
    if (isBlank(input.label)) this.refuse(`${at}.label`, "Every input needs a label.");
    if (!INPUT_KINDS.includes(input.kind)) {
      this.refuse(`${at}.kind`, `${input.kind ? `There is no input of the kind "${input.kind}".` : "Every input has a kind."} The kinds are ${INPUT_KINDS.join(", ")}.`);
      return undefined;
    }
    const kept: TerminalInput = {
      ...pick(input, ["id", "kind", "label", "required", "placeholder", "multiline", "multiple", "display", "accept", "precision"]),
    } as TerminalInput;
    this.mark(input, kept, at);
    this.texts(at, kept, ["label", "placeholder"]);
    if (input.options) {
      kept.options = list(input.options).map((option, index) => {
        if (isBlank(option.label)) this.refuse(`${at}.options[${index}].label`, "Every option needs a label.");
        const one = pick(option as unknown as NonNullable<TerminalInput["options"]>[number], ["id", "label", "detail"]) as NonNullable<TerminalInput["options"]>[number];
        this.mark(option, one, `${at}.options[${index}]`);
        this.texts(`${at}.options[${index}]`, one, ["label", "detail"]);
        return one;
      });
    }
    if (kept.kind === "choice" && !kept.options?.length) this.refuse(`${at}.options`, "A choice needs options to pick from.");
    if (kept.kind === "secret" && !this.host.keepsSecrets) this.refuse(at, "There is nowhere to keep a secret here, so it can't be asked for.");
    if (kept.kind === "file" && !kept.options?.length && !this.host.keepsFiles) return this.leave(at, "Files can't be taken here.");
    this.initial(kept, input.initial, at);
    if (this.draft.layers !== undefined) this.tie(kept, input.bind, at);
    return kept;
  }

  private initial(kept: TerminalInput, given: Data, at: string): void {
    if (given === undefined) return;
    if (typeof given === "string" && holesIn(given).length) { kept.initial = given; return; }
    if (isBlank(given) || kept.kind === "secret" || kept.kind === "location") {
      this.leave(`${at}.initial`, `This can't be filled in beforehand.`);
      return;
    }
    const read = readValue(kept, kept.kind === "choice" && typeof given === "string" && kept.multiple ? given.split(",").map((id) => id.trim()) : given);
    if ("value" in read) kept.initial = read.value;
    else this.leave(`${at}.initial`, read.problem);
  }

  /** On a full screen an input writes to a key of the state: the one it names, or one named after its id. */
  private tie(kept: TerminalInput, bind: string | undefined, at: string): void {
    if (kept.kind === "secret") {
      if (bind !== undefined) this.leave(`${at}.bind`, "A secret never enters the state.");
      return;
    }
    if (bind !== undefined && !Object.hasOwn(this.state, bind)) this.refuse(`${at}.bind`, `The state has no key "${bind}".`);
    kept.bind = bind ?? kept.id;
    if (!Object.hasOwn(this.state, kept.bind)) this.state[kept.bind] = null;
    if (kept.initial !== undefined && isBlank(this.state[kept.bind])) this.state[kept.bind] = kept.initial;
  }

  // ─── Lists and buttons ─────────────────────────────────────────────────────

  private list(given: TerminalList, at: string): TerminalList {
    const item = ["$item", "$index"];
    const kept: TerminalList = pick(given, ["title", "detail", "value", "badge", "section"]);
    if (given.from !== undefined) {
      if (!this.names.has(given.from)) this.refuse(`${at}.from`, `There is nothing named "${given.from}" in the rows or the state.`);
      kept.from = given.from;
      if (given.items) this.leave(`${at}.items`, `The items come from "${given.from}".`);
    } else if (given.items) {
      const seen = new Set<string>();
      kept.items = list(given.items).map((entry, index) => {
        if (!isFields(entry)) return { id: String(index), title: entry === null ? "" : String(entry) };
        const id = isBlank(entry.id) ? String(index) : String(entry.id);
        if (seen.has(id)) this.refuse(`${at}.items[${index}].id`, `Two items here have the id "${id}".`);
        seen.add(id);
        return { ...entry, id: (isBlank(entry.id) ? id : entry.id) as TerminalItem["id"] };
      });
    } else this.refuse(at, "A list needs items, or from with the name of the rows or the state key that holds them.");
    this.texts(at, kept, ["title", "detail", "value", "badge", "section"], item);
    if (given.image !== undefined) {
      const problem = this.pictureProblem(given.image);
      if (problem) this.leave(`${at}.image`, problem);
      else kept.image = given.image;
    }
    if (given.icon !== undefined) this.icon(given.icon, `${at}.icon`, kept);
    if (given.facts) kept.facts = this.facts(given.facts, `${at}.facts`, item);
    this.condition(given.when, `${at}.when`, [], kept);
    const buttons = list(given.buttons).map((button, index) => this.button(button as unknown as TerminalButton, `${at}.buttons[${index}]`, "item-button", []));
    if (buttons.length) kept.buttons = buttons;
    if (given.on_tap) kept.on_tap = this.operations(given.on_tap, `${at}.on_tap`, "item", item);
    return kept;
  }

  private button(button: TerminalButton, at: string, place: "button" | "item-button", inputs: ReadonlyArray<TerminalInput>): TerminalButton {
    const names = ["$inputs", ...(place === "item-button" ? ["$item", "$index"] : [])];
    const shown = names.filter((name) => name !== "$inputs");
    if (isBlank(button.label)) this.refuse(`${at}.label`, "Every button needs a label.");
    const kept = pick(button, ["id", "label", "style", "value", "confirm", "quiet", "skip_inputs"]) as TerminalButton;
    this.mark(button, kept, at, shown);
    this.texts(at, kept, ["label", "confirm"], shown);
    if (button.on_tap) kept.on_tap = this.operations(button.on_tap, `${at}.on_tap`, place, names, inputs);
    else if (place === "item-button") this.refuse(at, "A button on an item can't answer, and without on_tap this one would. Say what it does: emit to tell the agent, or write to change a cache.");
    if (button.action) {
      const decides = !button.on_tap || kept.on_tap!.some((operation) => operation.op === "decide");
      if (!decides || place === "item-button") this.leave(`${at}.action`, "An action runs with an answer, and this button gives none.");
      else {
        const { tool, input, account } = button.action;
        if (!tool) this.refuse(`${at}.action.tool`, "Name the tool to call.");
        else if (this.host.hasTool && !this.host.hasTool(tool)) this.refuse(`${at}.action.tool`, `You have no tool named "${tool}".`);
        else if (account && this.host.hasAccount && !this.host.hasAccount(tool, account)) this.refuse(`${at}.action.account`, `The tool "${tool}" has no account "${account}".`);
        this.holes(input, `${at}.action.input`, names, inputs);
        kept.action = { tool, ...(input ? { input } : {}), ...(account ? { account } : {}) };
      }
    }
    return kept;
  }

  private operations(given: ReadonlyArray<TerminalOperation>, at: string, place: Place, names: ReadonlyArray<string>, inputs?: ReadonlyArray<TerminalInput>): TerminalOperation[] {
    const operations = list(given).map((entry, index) => this.operation(entry as unknown as TerminalOperation, `${at}[${index}]`, place, names, inputs)).filter(present);
    // All of a tap happens or none of it does, and two caches can't be written as one.
    if (new Set(operations.flatMap((one) => one.op === "write" ? [one.cache] : [])).size > 1) this.refuse(at, "One tap can write to one cache. Keep the tables it changes in the same cache.");
    return operations;
  }

  private operation(operation: TerminalOperation, at: string, place: Place, names: ReadonlyArray<string>, inputs?: ReadonlyArray<TerminalInput>): TerminalOperation | undefined {
    const button = place === "button" || place === "item-button";
    switch (operation.op) {
      case "set":
      case "toggle":
        if (!Object.hasOwn(this.state, operation.key ?? "")) this.refuse(`${at}.key`, `The state has no key "${operation.key ?? ""}".`);
        this.holes(operation.value, `${at}.value`, names, inputs);
        return pick(operation, ["op", "key", "value"]) as TerminalOperation;
      case "push":
        if (!this.layerIds.has(operation.layer)) this.refuse(`${at}.layer`, `There is no layer "${operation.layer ?? ""}".`);
        return pick(operation, ["op", "layer"]) as TerminalOperation;
      case "pop":
        if (operation.layer !== undefined && !this.layerIds.has(operation.layer)) this.refuse(`${at}.layer`, `There is no layer "${operation.layer}".`);
        return pick(operation, ["op", "layer"]) as TerminalOperation;
      case "emit":
        if (!operation.event) this.refuse(`${at}.event`, "Name the event.");
        this.holes(operation.payload, `${at}.payload`, names, inputs);
        return pick(operation, ["op", "event", "payload"]) as TerminalOperation;
      case "write": {
        if (!button) this.refuse(at, `Only a button can write to a cache. ${place === "item" ? "Put it on a button of the item." : ""}`.trim());
        const design = this.cache(operation.cache, `${at}.cache`);
        const writes = list(operation.write);
        if (!writes.length) this.refuse(`${at}.write`, "Say what to write.");
        writes.forEach((write, index) => {
          const table = write.table as string | undefined;
          if (design && !Object.hasOwn(design.tables, table ?? "")) this.refuse(`${at}.write[${index}].table`, `The cache "${operation.cache}" has no table "${table ?? ""}".${known(Object.keys(design.tables))}`);
        });
        this.holes(writes, `${at}.write`, names, inputs);
        return { op: "write", cache: operation.cache, write: writes };
      }
      case "decide":
        if (place !== "button") this.refuse(at, "Only a button beside the list can answer. Tapping an item, or a button on it, never does.");
        return { op: "decide" };
      default:
        this.refuse(`${at}.op`, `There is no operation "${(operation as { op?: string }).op ?? ""}". They are set, toggle, push, pop, emit, write and decide.`);
        return undefined;
    }
  }

  // ─── What many parts share ─────────────────────────────────────────────────

  /** An icon, a tone and a `when`, which can sit beside many parts. */
  private mark(from: DataFields | TerminalPanel | TerminalFact | TerminalInput | TerminalButton, kept: { icon?: string; tone?: string; when?: TerminalCondition }, at: string, names: ReadonlyArray<string> = []): void {
    const { icon, tone, when } = from as { icon?: string; tone?: string; when?: TerminalCondition };
    if (icon !== undefined) this.icon(icon, `${at}.icon`, kept);
    if (tone !== undefined) {
      if (TONES.has(tone) || HEX_COLOUR.test(tone) || holesIn(tone).length) kept.tone = tone;
      else this.leave(`${at}.tone`, `"${tone}" is no tone. They are ${[...TONES].join(", ")}, or a hex colour.`);
    }
    this.condition(when, `${at}.when`, names, kept);
  }

  private icon(icon: string, at: string, kept: { icon?: string }): void {
    if (holesIn(icon).length || isEmoji(icon) || this.host.hasIcon?.(icon)) kept.icon = icon;
    else this.leave(at, `There is no icon "${icon}" here. One emoji always works.`);
  }

  private kept<T extends object>(from: T, at: string, names: ReadonlyArray<keyof T & string>): T {
    const kept = pick(from, names) as T & { icon?: string; tone?: string };
    const { icon, tone } = kept;
    delete kept.icon;
    delete kept.tone;
    this.mark({ icon, tone } as DataFields, kept, at);
    return kept;
  }

  /** In text a person reads, a hole that names nothing stays as it is. The agent hears of it, since it is often a slip. */
  private texts<T extends object>(at: string, holder: T, fields: ReadonlyArray<keyof T & string>, names: ReadonlyArray<string> = []): void {
    for (const field of fields) {
      const text = holder[field];
      if (typeof text !== "string") continue;
      const unknown = holesIn(text).find((path) => !this.declared(path, names));
      if (unknown) this.leave(at ? `${at}.${field}` : field, `{{${unknown}}} names nothing here, so it stays as written.`);
    }
  }

  /** In data that goes to a tool, an event or a cache, such a hole is a reason to refuse. */
  private holes(value: Data, at: string, names: ReadonlyArray<string>, inputs?: ReadonlyArray<TerminalInput>): void {
    for (const path of new Set(holesInData(value))) {
      if (!this.declared(path, names)) this.refuse(at, `{{${path}}} names nothing here.`);
      else if (inputs && path.startsWith("$inputs.") && !inputs.some((input) => input.id === path.split(".")[1])) this.refuse(at, `{{${path}}} names an input that isn't on the same tab.`);
    }
  }

  private declared(path: string, names: ReadonlyArray<string>): boolean {
    const first = firstName(path);
    return (this.names.has(first) || names.includes(first)) && keySteps(path).every((key) => this.names.has(key));
  }

  private condition(when: TerminalCondition | undefined, at: string, names: ReadonlyArray<string>, kept: { when?: TerminalCondition }): void {
    if (when === undefined) return;
    if (!this.isCondition(when, at)) return;
    for (const path of pathsOf(when)) {
      if (!isPath(path)) this.refuse(at, `"${path}" is no path. One looks like selected or listings.@selected.price, without braces.`);
      else if (!this.declared(path, names)) this.refuse(at, `"${path}" names nothing here.`);
    }
    kept.when = when;
  }

  private isCondition(when: TerminalCondition, at: string): boolean {
    const kinds = isFields(when) ? Object.keys(when) : [];
    const [kind] = kinds;
    const inside = (when as unknown as DataFields)?.[kind ?? ""];
    const nested = (parts: Data) => Array.isArray(parts) && parts.length > 0 && parts.every((part, index) => this.isCondition(part as TerminalCondition, `${at}.${kind}[${index}]`));
    const fits = kinds.length === 1 && (
      kind === "exists" ? typeof inside === "string"
      : kind === "equals" ? isFields(inside) && typeof inside.path === "string"
      : kind === "in" ? isFields(inside) && typeof inside.path === "string" && Array.isArray(inside.values)
      : kind === "not" ? isFields(inside) && this.isCondition(inside as unknown as TerminalCondition, `${at}.not`)
      : (kind === "all" || kind === "any") && nested(inside)
    );
    if (!fits) this.refuse(at, "This is no condition. One is exists with a path, equals with path and value, in with path and values, or not, all or any of them.");
    return fits;
  }

  private refuse(at: string, problem: string): void {
    if (!this.problems.some((one) => one.at === at && one.problem === problem)) this.problems.push({ at, problem });
  }

  private leave(at: string, problem: string, then?: () => void): undefined {
    this.leftOut.push({ at, problem });
    then?.();
    return undefined;
  }
}

const present = <T>(value: T | undefined): value is T => value !== undefined;
const list = (value: Data): DataFields[] => Array.isArray(value) ? value as DataFields[] : [];
const known = (names: ReadonlyArray<string>): string => names.length ? ` There is ${names.map((name) => `"${name}"`).join(", ")}.` : "";

function copy(to: TerminalDocument, from: TerminalDraft, names: ReadonlyArray<keyof TerminalDocument>): void {
  Object.assign(to, pick(from as unknown as TerminalDocument, names));
}
