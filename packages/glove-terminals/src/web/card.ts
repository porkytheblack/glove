// Drawing a terminal that the host has presented as a card.
//
// Every option is a ticket. Above its tear line is what the agent says, and
// below it what the person gives: the inputs and the buttons. Once it is
// answered, the answer takes their place.

import { httpsAddress, isEmoji } from "../check";
import type {
  TerminalButton, TerminalDocument, TerminalFact, TerminalFile, TerminalImage, TerminalInput, TerminalItem, TerminalList, TerminalOption, TerminalTab,
} from "../document";
import { isFields } from "../objects";
import { writeOut } from "../path";
import type { TerminalAnswer, TerminalObject } from "../terminal";
import { attributes, escape, Html, html, type Part } from "./html";
import { link, markdown } from "./markdown";
import { say, type TerminalPageWords } from "./words";

export interface CardOptions {
  readonly words: TerminalPageWords;
  /** SVG for an icon by its name. */
  readonly icon?: (name: string) => string | undefined;
}

export function drawTerminal(terminal: TerminalObject, options: CardOptions): Html {
  return new Drawing(terminal, options).whole();
}

class Drawing {
  private readonly document: TerminalDocument;
  private readonly words: TerminalPageWords;
  private readonly answers: ReadonlyMap<string, TerminalAnswer>;
  /** Whether this person can answer here. */
  private readonly answerable: boolean;

  constructor(private readonly terminal: TerminalObject, private readonly options: CardOptions) {
    this.document = terminal.document;
    this.words = options.words;
    this.answers = new Map(terminal.answers.map((answer) => [answer.tab, answer]));
    this.answerable = terminal.links.acts !== undefined;
  }

  whole(): Html {
    const { terminal, document, words } = this;
    const tabs = document.tabs ?? [];
    const layout = tabs.length < 2 ? "one" : document.mode === "multi" ? "all" : document.layout ?? "tabs";
    const chosen = tabs.find((tab) => this.answers.has(tab.id)) ?? tabs[0];
    return html`
      <header class="asks">${this.face()}<p>${this.asks()}</p></header>
      <h1 dir="auto">${document.title}</h1>
      ${document.prompt && html`<p class="prompt" dir="auto">${document.prompt}</p>`}
      ${this.ended()}
      ${terminal.access === "sign_in" && this.signIn()}
      ${layout === "tabs" && html`<div class="options" role="tablist">${tabs.map((tab) => this.option(tab, tab === chosen))}</div>`}
      <div class="tickets"${attributes({ "data-layout": layout, tabindex: layout === "carousel" ? 0 : undefined })}>
        ${tabs.map((tab) => this.ticket(tab, layout, tab === chosen))}
      </div>
      ${terminal.status === "open" && terminal.access !== "sign_in" && html`<p class="until">${this.timed(words.open_until, terminal.expires_at)}</p>`}
      ${this.answerable && html`<noscript><p class="notice">${words.no_script}</p></noscript>`}`;
  }

  // ─── Around the tickets ────────────────────────────────────────────────────

  private face(): Html {
    const { name, works_for } = this.terminal.agent;
    const first = [...(name ?? works_for ?? "").trim()][0];
    return html`<span class="face" aria-hidden="true">${first?.toUpperCase() ?? "?"}</span>`;
  }

  private asks(): string {
    const { words, terminal: { agent: { name, works_for } } } = this;
    if (name && works_for) return say(words.asks_for, { agent: name, person: works_for });
    return say(words.asks, { agent: name ?? (works_for ? say(words.somebodys_agent, { person: works_for }) : words.an_agent) });
  }

  private ended(): Html | undefined {
    const { status, expires_at } = this.terminal;
    if (status === "expired") return html`<p class="notice" role="status">${this.timed(this.words.expired, expires_at)}</p>`;
    if (status === "cancelled") return html`<p class="notice" role="status">${this.words.cancelled}</p>`;
    return undefined;
  }

  private signIn(): Html {
    const { words, terminal: { sign_in_url } } = this;
    return html`<section class="ticket"><div class="told"><p class="summary">${words.sign_in_to_see}</p></div>
      ${sign_in_url && html`<div class="give"><a class="button primary"${attributes({ href: sign_in_url })}>${words.sign_in}</a></div>`}</section>`;
  }

  /** The tab of an option: its name and the value that decides. */
  private option(tab: TerminalTab, chosen: boolean): Html {
    const { headline } = tab;
    return html`<button type="button" role="tab" class="option"${attributes({
      id: `option-${tab.id}`, "aria-controls": `ticket-${tab.id}`, "aria-selected": String(chosen), tabindex: chosen ? undefined : -1, ...tone(tab.tone),
    })}><span class="label" dir="auto">${this.icon(tab.icon)}${tab.label}</span>${headline && html`<span${attributes({ class: "value", ...tone(headline.tone) })} dir="auto">${headline.value}</span>`}</button>`;
  }

  // ─── A ticket ──────────────────────────────────────────────────────────────

  private ticket(tab: TerminalTab, layout: string, chosen: boolean): Html {
    const answer = this.answers.get(tab.id);
    // An option in a row of tabs says its name and value there.
    const named = layout === "tabs" || (layout === "one" && tab.label === this.document.title);
    const inputs = this.answerable && !answer ? tab.inputs ?? [] : [];
    const buttons = this.answerable && !answer ? tab.buttons ?? [] : [];
    const { headline } = tab;
    const told: Part[] = [
      this.images(tab.images),
      !named && html`<h2 dir="auto">${this.icon(tab.icon)}${tab.label}</h2>`,
      headline && (!named || layout === "one" || headline.caption) && html`<p class="headline" dir="auto">
        ${(!named || layout === "one") && html`<span${attributes({ class: "value", ...tone(headline.tone) })}>${headline.value}</span> `}${headline.caption && html`<span class="caption">${headline.caption}</span>`}</p>`,
      tab.summary && html`<p class="summary" dir="auto">${tab.summary}</p>`,
      this.facts(tab.facts),
      tab.content && html`<div class="content" dir="auto">${markdown(tab.content)}</div>`,
      this.files(tab.files),
      tab.list && this.list(tab.list, tab, answer !== undefined),
      this.source(tab.source),
    ].filter(Boolean);
    return html`<section${attributes({
      class: "ticket", id: `ticket-${tab.id}`, "data-tab": tab.id, role: layout === "tabs" ? "tabpanel" : undefined,
      "aria-labelledby": layout === "tabs" ? `option-${tab.id}` : undefined, hidden: layout === "tabs" && !chosen, "data-answered": answer !== undefined, ...tone(tab.tone),
    })}>
      ${told.length > 0 && html`<div class="told">${told}</div>`}
      ${(inputs.length > 0 || buttons.length > 0) && html`<div class="give">
        ${inputs.map((input) => this.input(tab, input))}
        ${this.buttons(buttons, tab)}
        <p class="says" role="status"></p>
      </div>`}
      ${answer && this.receipt(tab, answer)}
    </section>`;
  }

  private images(images: ReadonlyArray<TerminalImage> | undefined): Html | undefined {
    const drawn = (images ?? []).flatMap((image) => image.url ? [html`<img${attributes({ src: image.url, alt: image.alt ?? "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" })}>`] : []);
    return drawn.length ? html`<div class="images"${attributes({ "data-many": drawn.length > 1, tabindex: drawn.length > 1 ? 0 : undefined })}>${drawn}</div>` : undefined;
  }

  private facts(facts: ReadonlyArray<TerminalFact> | undefined): Html | undefined {
    if (!facts?.length) return undefined;
    return html`<dl class="facts">${facts.map((fact) => {
      const address = fact.kind === "link" ? httpsAddress(fact.value) : undefined;
      const value = address ? new Html(link(address, address.host.replace(/^www\./, "") + (address.pathname === "/" ? "" : address.pathname))) : fact.value;
      return html`<div>${(fact.name || fact.icon) && html`<dt dir="auto">${this.icon(fact.icon)}${fact.name}</dt>`}<dd${attributes({ "data-kind": fact.kind, ...tone(fact.tone) })} dir="auto">${value}</dd></div>`;
    })}</dl>`;
  }

  private files(files: ReadonlyArray<TerminalFile> | undefined): Html | undefined {
    const drawn = (files ?? []).flatMap((file) => file.url ? [html`<li><a${attributes({ href: file.url, target: "_blank", rel: "noopener" })}>${file.name ?? file.file}</a></li>`] : []);
    return drawn.length ? html`<ul class="files">${drawn}</ul>` : undefined;
  }

  private source(source: TerminalTab["source"]): Html | undefined {
    if (!source) return undefined;
    const address = httpsAddress(source.url);
    const site = source.name ?? address?.hostname.replace(/^www\./, "");
    if (!site) return undefined;
    const place = address ? link(address, site) : escape(site);
    const at = source.read_at && !Number.isNaN(Date.parse(source.read_at)) ? source.read_at : undefined;
    const written = escape(at ? this.words.read_on : this.words.read_at);
    return html`<p class="source">${new Html(say(written, { site: place, time: at ? time(at).text : "" }))}</p>`;
  }

  // ─── A list ────────────────────────────────────────────────────────────────

  private list(list: TerminalList, tab: TerminalTab, answered: boolean): Html | undefined {
    const items = list.items ?? [];
    if (!items.length) return undefined;
    const groups: Array<{ section?: string; items: TerminalItem[] }> = [];
    for (const item of items) {
      const section = text(item.section);
      if (!groups.length || groups.at(-1)!.section !== section) groups.push({ ...(section ? { section } : {}), items: [] });
      groups.at(-1)!.items.push(item);
    }
    const taps = this.answerable && !answered && list.on_tap !== undefined;
    return html`${groups.map((group) => html`${group.section && html`<h3 class="section" dir="auto">${group.section}</h3>`}
      <ul class="list">${group.items.map((item) => this.item(item, tab, taps, answered))}</ul>`)}`;
  }

  private item(item: TerminalItem, tab: TerminalTab, taps: boolean, answered: boolean): Html {
    const [title, detail, value, badge] = [text(item.title), text(item.detail), text(item.value), text(item.badge)];
    const image = httpsAddress(text(item.image));
    const id = String(item.id);
    const row = html`${image ? html`<img class="thumb"${attributes({ src: image.href, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" })}>` : this.icon(text(item.icon))}
      <span class="words"><span class="title" dir="auto">${title ?? id}</span>${detail && html`<span class="detail" dir="auto">${detail}</span>`}</span>
      ${(value || badge) && html`<span class="side">${value && html`<span class="value" dir="auto">${value}</span>`}${badge && html`<span class="badge" dir="auto">${badge}</span>`}</span>`}`;
    const buttons = this.answerable && !answered && Array.isArray(item.buttons) ? item.buttons as TerminalButton[] : [];
    return html`<li>${taps
      ? html`<button type="button" class="row"${attributes({ "data-tap": tab.id, "data-item": id, "aria-pressed": item.selected ? "true" : undefined })}>${row}</button>`
      : html`<div class="row">${row}</div>`}
      ${Array.isArray(item.facts) && this.facts(item.facts as TerminalFact[])}
      ${this.buttons(buttons, tab, id)}</li>`;
  }

  // ─── What the person gives ─────────────────────────────────────────────────

  private input(tab: TerminalTab, input: TerminalInput): Html {
    const id = `input-${tab.id}-${input.id}`;
    const group = (input.kind === "choice" && input.display !== "menu") || input.kind === "file" || input.kind === "location";
    const words = html`${this.icon(input.icon)}<span dir="auto">${input.label}</span>${!input.required && html` <span class="optional">${this.words.optional}</span>`}`;
    return html`<div class="field"${attributes({
      "data-input": input.id, "data-kind": input.kind, "data-multiple": input.multiple, role: group ? "group" : undefined, "aria-labelledby": group ? `${id}-label` : undefined,
    })}>
      ${group ? html`<span class="label"${attributes({ id: `${id}-label` })}>${words}</span>` : html`<label class="label"${attributes({ for: id })}>${words}</label>`}
      ${this.control(tab, input, id)}
      <p class="problem"${attributes({ id: `${id}-problem` })}></p>
    </div>`;
  }

  private control(tab: TerminalTab, input: TerminalInput, id: string): Html | undefined {
    const { words } = this;
    const name = `${tab.id}/${input.id}`;
    const start = input.initial;
    const box = (type: string, more: Parameters<typeof attributes>[0] = {}) => html`<input${attributes({
      id, name, type, placeholder: input.placeholder, value: start === undefined ? undefined : writeOut(start), "aria-describedby": `${id}-problem`, "aria-required": input.required ? "true" : undefined, ...more,
    })}>`;
    switch (input.kind) {
      case "text": return input.multiline
        ? html`<textarea rows="3"${attributes({ id, name, placeholder: input.placeholder, "aria-describedby": `${id}-problem`, "aria-required": input.required ? "true" : undefined })}>
${start === undefined ? "" : writeOut(start)}</textarea>`
        : box("text");
      case "number": return box("number", { step: "any", inputmode: "decimal" });
      case "email": return box("email", { autocomplete: "email" });
      case "phone": return box("tel", { autocomplete: "tel" });
      case "date": return box("date");
      case "secret": return html`${box("password", { value: undefined, autocomplete: "off", spellcheck: "false", autocapitalize: "off" })}<p class="hint">${words.secret}</p>`;
      case "choice": return this.choice(input, id, name);
      case "file": return html`${this.optionList(input.options ?? [], id, name, "checkbox", chosen(start))}
        <ul class="added"></ul>
        <label class="button">${input.multiple ? words.add_files : words.add_file}<input type="file"${attributes({ id, accept: input.accept?.join(","), multiple: input.multiple, "aria-describedby": `${id}-problem` })}></label>`;
      case "location": return html`<button type="button" class="button"${attributes({ "data-locate": input.precision ?? "approximate", "aria-describedby": `${id}-hint ${id}-problem` })}>${words.share_location}</button>
        <p class="hint"${attributes({ id: `${id}-hint` })}>${input.precision === "exact" ? words.shares_exactly : words.shares_about}</p>`;
    }
  }

  private choice(input: TerminalInput, id: string, name: string): Html | undefined {
    const options = input.options ?? [];
    const start = chosen(input.initial);
    if (input.display !== "menu") return this.optionList(options, id, name, input.multiple ? "checkbox" : "radio", start);
    return html`<select${attributes({ id, name, multiple: input.multiple, "aria-describedby": `${id}-problem` })}>
      ${!input.multiple && html`<option value="">${this.words.choose}</option>`}
      ${options.map((option) => html`<option${attributes({ value: option.id, selected: start.includes(option.id) })}>${option.label}${option.detail && `, ${option.detail}`}</option>`)}
    </select>`;
  }

  private optionList(options: ReadonlyArray<TerminalOption>, id: string, name: string, type: "checkbox" | "radio", start: ReadonlyArray<string>): Html | undefined {
    if (!options.length) return undefined;
    return html`<div class="choices">${options.map((option, index) => html`<label class="choice"><input${attributes({
      type, name, value: option.id, checked: start.includes(option.id), id: index ? undefined : id, "aria-describedby": `${id}-problem`,
    })}><span class="words"><span class="title" dir="auto">${this.icon(option.icon)}${option.label}</span>${option.detail && html`<span class="detail" dir="auto">${option.detail}</span>`}</span></label>`)}</div>`;
  }

  /** Every button, with what it will do beside it. One with a `confirm` opens the question that its second tap answers. */
  private buttons(buttons: ReadonlyArray<TerminalButton>, tab: TerminalTab, item?: string): Html | undefined {
    if (!buttons.length) return undefined;
    const { words } = this;
    const small = item !== undefined;
    return html`<div class="buttons"${attributes({ "data-small": small })}>${buttons.map((button) => {
      const press = attributes({ "data-tab": tab.id, "data-button": button.id, "data-item": item, "data-skips": button.skip_inputs });
      const label = html`${this.icon(button.icon)}<span dir="auto">${button.label}</span>`;
      const looks = `button${button.style ? ` ${button.style}` : button.quiet ? " quiet" : ""}`;
      const more = button.unavailable ?? (button.needs_sign_in ? words.sign_in_first : undefined);
      return html`<div class="press">
        <button type="button"${attributes({ class: looks, disabled: button.unavailable !== undefined, "data-asks": button.confirm !== undefined, ...(button.style ? {} : tone(button.tone)) })}${press}>${label}</button>
        ${button.does && html`<p class="does" dir="auto">${button.does}</p>`}
        ${more && html`<p class="does">${more}</p>`}
        ${button.confirm !== undefined && html`<div class="sure" role="group" hidden><p dir="auto">${button.confirm}</p>
          <button type="button"${attributes({ class: `button ${button.style ?? "primary"}`, "data-sure": true })}${press}>${label}</button>
          <button type="button" class="button quiet" data-back>${words.back}</button></div>`}
      </div>`;
    })}</div>`;
  }

  // ─── What was answered ─────────────────────────────────────────────────────

  private receipt(tab: TerminalTab, answer: TerminalAnswer): Html {
    const { words } = this;
    const given = (tab.inputs ?? []).flatMap((input) => {
      const secret = answer.secrets?.some((one) => one.input === input.id);
      const value = secret ? "••••••" : this.given(input, answer.inputs[input.id]);
      return value ? [{ name: input.label, value }] : [];
    });
    const { action } = answer;
    const went = action && { pending: words.running, running: words.running, done: words.done, failed: words.failed, unknown: words.unknown }[action.state];
    const says = answer.by.name ? say(words.answered_by, { person: answer.by.name }) : words.answered;
    return html`<div class="receipt">
      <p class="stamp" dir="auto">${answer.label}</p>
      <p class="who">${this.timed(says, answer.at)}</p>
      ${this.facts(given)}
      ${action && html`<p class="went"${attributes({ "data-state": action.state })}>${went}${action.note ? `: ${action.note}` : ""}</p>`}
    </div>`;
  }

  /** A value as the person knows it. */
  private given(input: TerminalInput, value: unknown): string {
    if (value === undefined || value === null) return "";
    if (input.kind === "location") return isFields(value) ? `${writeOut(value.lat)}, ${writeOut(value.lng)}` : "";
    const label = (one: unknown) => input.options?.find((option) => option.id === one)?.label;
    if (input.kind === "file") {
      const files = Array.isArray(value) ? value : [value];
      const named = files.map(label).filter((one) => one !== undefined);
      const others = files.length - named.length;
      const { one_file, many_files } = this.words;
      return [...named, ...(others ? [others === 1 ? one_file : say(many_files, { count: String(others) })] : [])].join(", ");
    }
    return Array.isArray(value) ? value.map((one) => label(one) ?? writeOut(one)).join(", ") : label(value) ?? writeOut(value);
  }

  // ─── Small things ──────────────────────────────────────────────────────────

  private icon(name: string | undefined): Html | undefined {
    if (!name) return undefined;
    const svg = this.options.icon?.(name);
    if (svg) return html`<span class="icon" aria-hidden="true">${new Html(svg)}</span>`;
    return isEmoji(name) ? html`<span class="icon" aria-hidden="true">${name}</span>` : undefined;
  }

  private timed(words: string, at: string): Html {
    return new Html(say(escape(words), { time: time(at).text }));
  }
}

/** A moment, for the page's script to write in the person's own time and language. */
function time(at: string): Html {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(at);
  const [date, clock] = new Date(at).toISOString().split("T") as [string, string];
  return html`<time${attributes({ datetime: at, "data-day": day })}>${day ? date : `${date} ${clock.slice(0, 5)} UTC`}</time>`;
}

const text = (value: unknown): string | undefined => value === undefined || value === null || value === "" ? undefined : String(value);

const chosen = (start: unknown): string[] => (Array.isArray(start) ? start : [start]).filter((one) => one !== undefined && one !== null).map(String);

const TONES = new Set(["accent", "positive", "negative", "warning", "info", "muted"]);

function tone(name: string | undefined): { "data-tone"?: string; style?: string } {
  if (!name) return {};
  if (TONES.has(name)) return { "data-tone": name };
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(name) ? { "data-tone": "own", style: `--own: ${name}` } : {};
}
