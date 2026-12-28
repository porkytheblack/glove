// What there is to draw of a terminal, and what can be done with each part.
//
// Nothing here says how anything looks. An app draws these parts with its own
// elements, and calls the functions on them when the person does something.

import { httpsAddress, shortAddress } from "../address";
import type { TerminalButton, TerminalDocument, TerminalFact, TerminalInput, TerminalItem, TerminalTab } from "../document";
import type { AnswerAction, TerminalAnswer, TerminalObject } from "../terminal";
import { INPUT_KINDS } from "../values";
import { firstTab, givenWith, groupsOf, howItWent, layoutOf, sourceOf, textOf, whoAsks, type CardLayout } from "../web/shown";
import { say } from "../web/words";
import type { Given, GivenPlace } from "./given";
import { webAddress } from "./link";
import type { TerminalWords } from "./words";

/**
 * `draft`: it is still being written, and nothing can be pressed.
 * `sign_in`: the person has to sign in to see it. `missing`: there is no
 * terminal for them behind the link. `failed`: its host didn't answer.
 * `elsewhere`: it has something this version can't draw, so show its link.
 */
export type TerminalState = "loading" | "draft" | "open" | "resolved" | "expired" | "cancelled" | "sign_in" | "missing" | "failed" | "elsewhere";

export interface TerminalView {
  readonly state: TerminalState;
  readonly url?: string;
  readonly title: string;
  readonly prompt?: string;
  readonly lang?: string;
  readonly agent: TerminalObject["agent"];
  /** Whose agent asks, as a sentence. */
  readonly asks?: string;
  /** Until when it can be answered, as a sentence. */
  readonly until?: string;
  readonly layout: CardLayout;
  readonly tabs: ReadonlyArray<TabView>;
  /** The tabs to draw now: the chosen one in `tabs`, and all of them in every other layout. */
  readonly shown: ReadonlyArray<TabView>;
  /** Something the person should know about the terminal as a whole. */
  readonly notice?: NoticeView;
  /** Something the person did is on its way. */
  readonly busy: boolean;
  /** What a terminal says by itself, for the few words an app writes on its own. */
  readonly words: TerminalWords;
}

export interface NoticeView {
  readonly text: string;
  /** Something is wrong, and the person can do something about it. */
  readonly wrong: boolean;
  readonly link?: { readonly href: string; readonly label: string };
  readonly retry?: { readonly label: string; readonly press: () => void };
}

export interface TabView {
  readonly id: string;
  readonly label: string;
  /** The label, where nothing else on the card says it already. */
  readonly heading?: string;
  readonly icon?: string;
  readonly tone?: string;
  readonly headline?: TerminalTab["headline"];
  readonly summary?: string;
  readonly facts: ReadonlyArray<FactView>;
  /** Markdown. */
  readonly content?: string;
  readonly images: ReadonlyArray<{ readonly url: string; readonly alt: string }>;
  readonly files: ReadonlyArray<{ readonly name: string; readonly url: string }>;
  readonly groups: ReadonlyArray<{ readonly section?: string; readonly items: ReadonlyArray<ItemView> }>;
  readonly source?: { readonly text: string; readonly site: string; readonly href?: string; readonly host?: string };
  readonly inputs: ReadonlyArray<InputView>;
  readonly buttons: ReadonlyArray<ButtonView>;
  readonly answer?: AnswerView;
  /** What came of what the person did here. */
  readonly notice?: NoticeView;
  readonly chosen: boolean;
  readonly choose: () => void;
}

export interface FactView {
  readonly name?: string;
  readonly value: string;
  readonly kind?: TerminalFact["kind"];
  readonly icon?: string;
  readonly tone?: string;
  /** Of a link. `value` is then its short address. */
  readonly href?: string;
}

export interface ItemView {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly value?: string;
  readonly badge?: string;
  readonly image?: string;
  readonly icon?: string;
  readonly selected: boolean;
  readonly facts: ReadonlyArray<FactView>;
  readonly buttons: ReadonlyArray<ButtonView>;
  /** There when the item itself can be tapped. */
  readonly press?: () => void;
}

interface InputBase {
  readonly id: string;
  readonly label: string;
  readonly required: boolean;
  readonly icon?: string;
  readonly hint?: string;
  readonly problem?: string;
  readonly disabled: boolean;
}

/** An input that holds a line of text. `type` is what an HTML input calls it. */
export interface TextInputView extends InputBase {
  readonly kind: "text" | "number" | "email" | "phone" | "date" | "secret";
  readonly type: "text" | "number" | "email" | "tel" | "date" | "password";
  readonly value: string;
  readonly placeholder?: string;
  readonly multiline: boolean;
  readonly set: (value: string) => void;
}

export interface OptionView {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: string;
  readonly chosen: boolean;
  /** Choose it. Where several may be chosen, a second time takes it back. */
  readonly choose: () => void;
}

export interface ChoiceInputView extends InputBase {
  readonly kind: "choice";
  readonly multiple: boolean;
  readonly display: "list" | "menu";
  readonly options: ReadonlyArray<OptionView>;
  readonly value: ReadonlyArray<string>;
  readonly set: (ids: ReadonlyArray<string>) => void;
}

export interface FileInputView extends InputBase {
  readonly kind: "file";
  readonly multiple: boolean;
  readonly accept?: ReadonlyArray<string>;
  /** Files the agent offers. */
  readonly options: ReadonlyArray<OptionView>;
  /** Files the person added. */
  readonly files: ReadonlyArray<{ readonly id: string; readonly name: string; readonly remove: () => void }>;
  /** Send files to the host. Missing where it takes none. */
  readonly add?: (files: Iterable<File>) => void;
}

export interface LocationInputView extends InputBase {
  readonly kind: "location";
  readonly precision: "approximate" | "exact";
  readonly place?: GivenPlace;
  /** Ask the device where it is. */
  readonly share: () => void;
  /** Give a place the app knows by itself. */
  readonly set: (place: GivenPlace) => void;
}

export type InputView = TextInputView | ChoiceInputView | FileInputView | LocationInputView;

export interface ButtonView {
  readonly id: string;
  readonly label: string;
  readonly style?: TerminalButton["style"];
  readonly quiet: boolean;
  readonly icon?: string;
  readonly tone?: string;
  /** What pressing it does, in the host's own words. Show it. */
  readonly does?: string;
  /** Why it can't be used now, or what has to happen first. */
  readonly note?: string;
  readonly disabled: boolean;
  /** It was pressed, and there is no reply yet. Presses until then do nothing. */
  readonly busy: boolean;
  readonly press: () => void;
  /** There after the first tap of a button that takes two. Show the question in its place. */
  readonly asking?: { readonly question: string; readonly back: string; readonly yes: () => void; readonly no: () => void };
}

export interface AnswerView {
  readonly label: string;
  /** Who answered and when, as one line. */
  readonly by: string;
  readonly at: string;
  readonly given: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  /** How what the button does went. */
  readonly action?: { readonly state: AnswerAction["state"]; readonly text: string };
}

/** What a client knows, from which the view is made. */
export interface Known {
  readonly state: "loading" | "missing" | "failed" | "ready";
  readonly url?: string;
  /** Where the terminal came from. */
  readonly address?: string;
  readonly terminal?: TerminalObject;
  readonly draft?: TerminalDocument;
  readonly chosen?: string;
  readonly problems: ReadonlyMap<string, string>;
  readonly says: ReadonlyMap<string, Omit<NoticeView, "retry">>;
  /** The button that waits for its second tap, and the one that was pressed. */
  readonly asking?: string;
  readonly pressed?: string;
  readonly words: TerminalWords;
}

/** What the person can do. */
export interface Hands {
  given(tab: string, input: TerminalInput): Given;
  put(tab: string, input: TerminalInput, given: Given): void;
  add(tab: string, input: TerminalInput, files: Iterable<File>): void;
  share(tab: string, input: TerminalInput): void;
  choose(tab: string): void;
  press(tab: string, button: TerminalButton, item?: string): void;
  sure(tab: string, button: TerminalButton, item?: string): void;
  back(): void;
  tap(tab: string, item: string): void;
  retry(): void;
}

const NOTHING: TerminalDocument = { title: "" };

export const buttonName = (tab: string, button: string, item?: string): string => JSON.stringify([tab, button, item ?? null]);
export const inputName = (tab: string, input: string): string => JSON.stringify([tab, input]);

/** Whether every part of it is something this version knows. */
export function canDraw({ version, document }: TerminalObject): boolean {
  return version === 1 && (document.tabs ?? []).every((tab) => (tab.inputs ?? []).every((input) => INPUT_KINDS.includes(input.kind)));
}

export function viewOf(known: Known, hands: Hands): TerminalView {
  return new Viewing(known, hands).whole();
}

class Viewing {
  private readonly words: TerminalWords;
  private readonly terminal: TerminalObject | undefined;
  private readonly state: TerminalState;
  private readonly document: TerminalDocument;
  private readonly base: string | undefined;
  /** Whether inputs and buttons are drawn at all. In a draft they are, and do nothing. */
  private readonly answerable: boolean;

  constructor(private readonly known: Known, private readonly hands: Hands) {
    this.words = known.words;
    this.terminal = known.state === "ready" ? known.terminal : undefined;
    this.state = this.stateNow();
    this.document = this.terminal?.document ?? (this.state === "draft" ? known.draft! : NOTHING);
    this.base = known.address ?? known.url;
    this.answerable = this.state === "draft" || (this.state === "open" && this.terminal?.links.acts !== undefined);
  }

  whole(): TerminalView {
    const { document, terminal, state, words, known } = this;
    const layout = layoutOf(document);
    const all = state === "elsewhere" ? [] : document.tabs ?? [];
    const chosen = all.find((tab) => tab.id === known.chosen) ?? firstTab(all, terminal?.answers ?? []);
    const tabs = all.map((tab) => this.tab(tab, layout, tab === chosen));
    const notice = this.notice();
    return {
      state, layout, tabs, words, title: document.title, agent: terminal?.agent ?? {}, busy: known.pressed !== undefined,
      shown: layout === "tabs" ? tabs.filter((tab) => tab.chosen) : tabs,
      ...some({
        url: known.url ?? terminal?.url, prompt: document.prompt, lang: document.lang, notice,
        asks: terminal && whoAsks(terminal.agent, words),
        until: state === "open" ? say(words.open_until, { time: timeText(terminal!.expires_at) }) : undefined,
      }),
    };
  }

  private stateNow(): TerminalState {
    const { state, draft } = this.known;
    if (state === "loading") return draft ? "draft" : "loading";
    if (state !== "ready" || !this.terminal) return state === "failed" ? "failed" : "missing";
    if (!canDraw(this.terminal)) return "elsewhere";
    return this.terminal.access === "sign_in" ? "sign_in" : this.terminal.access === "none" ? "missing" : this.terminal.status;
  }

  private notice(): NoticeView | undefined {
    const { words, terminal, known: { url } } = this;
    const link = (address: string | undefined, label: string) => {
      const href = webAddress(address, this.base)?.href;
      return href ? { link: { href, label } } : {};
    };
    switch (this.state) {
      case "expired": return { text: say(words.expired, { time: timeText(terminal!.expires_at) }), wrong: false };
      case "cancelled": return { text: words.cancelled, wrong: false };
      case "sign_in": return { text: words.sign_in_to_see, wrong: false, ...link(terminal!.sign_in_url, words.sign_in) };
      case "missing": return { text: words.nothing_more, wrong: false };
      case "failed": return { text: words.not_loaded, wrong: true, retry: { label: words.again, press: () => { this.hands.retry(); } } };
      case "elsewhere": return { text: words.own_page, wrong: false, ...link(url ?? terminal!.url, words.open_page) };
      default: return undefined;
    }
  }

  private tab(tab: TerminalTab, layout: CardLayout, chosen: boolean): TabView {
    const answer = this.terminal?.answers.find((one) => one.tab === tab.id);
    const named = layout === "tabs" || (layout === "one" && tab.label === this.document.title);
    const gives = this.answerable && !answer;
    const taps = gives && tab.list?.on_tap !== undefined;
    const source = sourceOf(tab);
    return {
      id: tab.id, label: tab.label, chosen, choose: () => { this.hands.choose(tab.id); },
      facts: this.facts(tab.facts),
      images: (tab.images ?? []).flatMap((image) => { const url = webAddress(image.url, this.base); return url ? [{ url: url.href, alt: image.alt ?? "" }] : []; }),
      files: (tab.files ?? []).flatMap((file) => { const url = webAddress(file.url, this.base); return url ? [{ url: url.href, name: file.name ?? file.file }] : []; }),
      groups: groupsOf(tab.list?.items ?? []).map(({ section, items }) => ({ ...some({ section }), items: items.map((item) => this.item(tab, item, taps, gives)) })),
      inputs: gives ? (tab.inputs ?? []).map((input) => this.input(tab, input)) : [],
      buttons: gives ? (tab.buttons ?? []).map((button) => this.button(tab, button)) : [],
      ...some({
        heading: named ? undefined : tab.label, icon: tab.icon, tone: tab.tone, headline: tab.headline, summary: tab.summary, content: tab.content,
        answer: answer && this.answer(tab, answer), notice: this.known.says.get(tab.id),
        source: source && {
          text: say(source.at ? this.words.read_on : this.words.read_at, { site: source.site, time: source.at ? timeText(source.at) : "" }),
          site: source.site, ...(source.address ? { href: source.address.href, host: source.address.host.replace(/^www\./, "") } : {}),
        },
      }),
    };
  }

  private facts(facts: ReadonlyArray<TerminalFact> | undefined): FactView[] {
    return (facts ?? []).map((fact) => {
      const address = fact.kind === "link" ? httpsAddress(fact.value) : undefined;
      return { value: address ? shortAddress(address) : fact.value ?? "", ...some({ name: fact.name, kind: fact.kind, icon: fact.icon, tone: fact.tone, href: address?.href }) };
    });
  }

  private item(tab: TerminalTab, item: TerminalItem, taps: boolean, gives: boolean): ItemView {
    const id = String(item.id);
    return {
      id, title: textOf(item.title) ?? id, selected: Boolean(item.selected),
      facts: this.facts(Array.isArray(item.facts) ? item.facts as TerminalFact[] : undefined),
      buttons: gives && Array.isArray(item.buttons) ? (item.buttons as TerminalButton[]).map((button) => this.button(tab, button, id)) : [],
      ...some({
        detail: textOf(item.detail), value: textOf(item.value), badge: textOf(item.badge), icon: textOf(item.icon), image: httpsAddress(textOf(item.image))?.href,
        press: taps ? () => { this.hands.tap(tab.id, id); } : undefined,
      }),
    };
  }

  private input({ id: tab }: TerminalTab, input: TerminalInput): InputView {
    const { hands, words } = this;
    const given = hands.given(tab, input);
    const put = (next: Given) => { hands.put(tab, input, next); };
    const base = {
      id: input.id, label: input.label, required: input.required ?? false, disabled: this.state === "draft",
      ...some({ icon: input.icon, problem: this.known.problems.get(inputName(tab, input.id)) }),
    };
    const chosen = "chosen" in given ? given.chosen : [];
    const added = "added" in given ? given.added : [];
    const options = (input.options ?? []).map((option): OptionView => ({
      ...option, chosen: chosen.includes(option.id),
      choose: () => {
        const own = chosen.includes(option.id);
        if (input.multiple) put({ chosen: own ? chosen.filter((one) => one !== option.id) : [...chosen, option.id], added });
        // A file that was offered can be left out again. Of a choice, one stays chosen.
        else put({ chosen: own && input.kind === "file" ? [] : [option.id], added: [] });
      },
    }));
    switch (input.kind) {
      case "choice": return {
        ...base, kind: "choice", multiple: input.multiple ?? false, display: input.display ?? "list", options, value: chosen,
        set: (ids) => { put({ chosen: input.multiple ? ids : ids.slice(0, 1), added: [] }); },
      };
      case "file": return {
        ...base, kind: "file", multiple: input.multiple ?? false, options,
        files: added.map((file) => ({ ...file, remove: () => { put({ chosen, added: added.filter((one) => one.id !== file.id) }); } })),
        ...some({ accept: input.accept, add: this.terminal?.links.files ? (files: Iterable<File>) => { hands.add(tab, input, files); } : undefined }),
      };
      case "location": {
        const place = "place" in given ? given.place : undefined;
        return {
          ...base, kind: "location", precision: input.precision ?? "approximate", ...some({ place }),
          hint: place ? words.shared : input.precision === "exact" ? words.shares_exactly : words.shares_about,
          share: () => { hands.share(tab, input); }, set: (next) => { put({ place: next }); },
        };
      }
      default: return {
        ...base, kind: input.kind, type: HTML_TYPES[input.kind], value: "text" in given ? given.text : "", multiline: input.multiline ?? false,
        ...some({ placeholder: input.placeholder, hint: input.kind === "secret" ? words.secret : undefined }),
        set: (text) => { put({ text }); },
      };
    }
  }

  private button({ id: tab }: TerminalTab, button: TerminalButton, item?: string): ButtonView {
    const { hands, words, known } = this;
    const name = buttonName(tab, button.id, item);
    return {
      id: button.id, label: button.label, quiet: button.quiet ?? false, busy: known.pressed === name,
      disabled: this.state === "draft" || button.unavailable !== undefined,
      press: () => { hands.press(tab, button, item); },
      ...some({
        style: button.style, icon: button.icon, tone: button.tone, does: button.does,
        note: button.unavailable ?? (button.needs_sign_in ? words.sign_in_first : undefined),
        asking: button.confirm !== undefined && known.asking === name
          ? { question: button.confirm, back: words.back, yes: () => { hands.sure(tab, button, item); }, no: () => { hands.back(); } }
          : undefined,
      }),
    };
  }

  private answer(tab: TerminalTab, answer: TerminalAnswer): AnswerView {
    const { words } = this;
    const { name } = answer.by;
    return {
      label: answer.label, at: answer.at, given: givenWith(answer, tab.inputs ?? [], words),
      by: say(name ? words.answered_by : words.answered, { time: timeText(answer.at), ...(name ? { person: name } : {}) }),
      ...some({ action: answer.action && { state: answer.action.state, text: howItWent(answer.action, words) } }),
    };
  }
}

const HTML_TYPES = { text: "text", number: "number", email: "email", phone: "tel", date: "date", secret: "password" } as const;

/** A moment in the person's own time and language. A day without a time is the same day everywhere. */
function timeText(at: string): string {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return at;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(at);
  return new Intl.DateTimeFormat(undefined, day ? { dateStyle: "medium", timeZone: "UTC" } : { dateStyle: "medium", timeStyle: "short" }).format(time);
}

type Some<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Only the fields that have a value. */
function some<T extends object>(fields: T): Some<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Some<T>;
}
