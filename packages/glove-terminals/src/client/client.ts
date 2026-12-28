// A terminal on somebody's screen: it is read from its link, kept in step with
// its host, and sends what the person does.

import type { TerminalButton, TerminalDocument, TerminalInput } from "../document";
import type { InputProblem, TerminalAct, TerminalObject } from "../terminal";
import { say } from "../web/words";
import { listen, pause } from "./follow";
import { givenAtFirst, placeAs, valueOf, type Given } from "./given";
import { absolute, findTerminal, withOwnLinks } from "./link";
import { deliver, newKey, sendFile } from "./send";
import { buttonName, inputName, viewOf, type Hands, type Known, type NoticeView, type TerminalView } from "./view";
import { CLIENT_WORDS, type TerminalWords } from "./words";

export interface TerminalClientOptions {
  /** The terminal's link. Without it there is only the draft to see. */
  readonly url?: string;
  /** What there is of it while the agent is still writing, as its draft events give it. */
  readonly draft?: TerminalDocument;
  /** The terminal, when it was read already, for example on the server with `readTerminal`. */
  readonly terminal?: TerminalObject;
  /** Makes the requests. The platform's own when left out. */
  readonly fetch?: typeof fetch;
  /** Other words for what isn't the agent's, for example in another language. */
  readonly words?: Partial<TerminalWords>;
  /** Hear of changes as they happen. True when left out. */
  readonly follow?: boolean;
}

export interface TerminalClient {
  /** Told of every change. The terminal is read and followed as long as somebody listens. */
  subscribe(listener: () => void): () => void;
  /** What there is to draw. The same object until something changes. */
  getSnapshot(): TerminalView;
  /** Read it again now. */
  refresh(): Promise<void>;
  /** Show a newer draft. */
  setDraft(draft: TerminalDocument | undefined): void;
}

/** A second tap this soon after the first is the same finger. */
const SAME_TAP_MS = 350;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;
/** How often to look where changes can't be followed. */
const LOOK_MS = 10_000;
/** A device cuts the connections of an app it doesn't show. */
const AWAY_MS = 5_000;

export function createTerminalClient(options: TerminalClientOptions): TerminalClient {
  const client = new Client(options);
  return {
    subscribe: (listener) => client.subscribe(listener),
    getSnapshot: () => client.view(),
    refresh: () => client.refresh(),
    setDraft: (draft) => { client.setDraft(draft); },
  };
}

class Client implements Hands {
  private readonly listeners = new Set<() => void>();
  private readonly words: TerminalWords;
  private readonly fetch: typeof fetch;
  private readonly url: string | undefined;

  private state: Known["state"] = "loading";
  private terminal: TerminalObject | undefined;
  private draft: TerminalDocument | undefined;
  private address: string | undefined;
  /** Where to hear of changes. It is kept while a button is carried out, when the host gives no address any more. */
  private stream: string | undefined;

  private readonly givens = new Map<string, Given>();
  private readonly problems = new Map<string, string>();
  private readonly says = new Map<string, Omit<NoticeView, "retry">>();
  private chosen: string | undefined;
  private asking: string | undefined;
  private askedAt = 0;
  private pressed: string | undefined;

  private drawn: TerminalView | undefined;
  private reading: Promise<void> | undefined;
  private readAgain = false;
  private following: AbortController | undefined;
  private awaySince = 0;

  constructor(private readonly options: TerminalClientOptions) {
    this.words = { ...CLIENT_WORDS, ...options.words };
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.url = options.url ?? options.terminal?.url;
    this.draft = options.draft;
    if (options.terminal) this.take(options.terminal, absolute(this.url!));
  }

  // ─── Listening ─────────────────────────────────────────────────────────────

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.begin();
    return () => {
      if (this.listeners.delete(listener) && !this.listeners.size) this.end();
    };
  }

  view(): TerminalView {
    const { state, url, address, terminal, draft, chosen, problems, says, asking, pressed, words } = this;
    return this.drawn ??= viewOf({
      state, problems, says, words,
      ...(url ? { url } : {}), ...(address ? { address } : {}), ...(terminal ? { terminal } : {}), ...(draft ? { draft } : {}),
      ...(chosen ? { chosen } : {}), ...(asking ? { asking } : {}), ...(pressed ? { pressed } : {}),
    }, this);
  }

  setDraft(draft: TerminalDocument | undefined): void {
    if (draft === this.draft) return;
    this.draft = draft;
    this.changed();
  }

  private changed(): void {
    this.drawn = undefined;
    for (const listener of [...this.listeners]) listener();
  }

  private begin(): void {
    globalThis.document?.addEventListener?.("visibilitychange", this.looked);
    if (this.terminal) this.follow();
    else if (!this.reading) void this.refresh();
  }

  private end(): void {
    globalThis.document?.removeEventListener?.("visibilitychange", this.looked);
    this.unfollow();
  }

  /** The person went away, or came back. */
  private readonly looked = (): void => {
    if (globalThis.document.hidden) {
      this.awaySince = Date.now();
      this.unfollow();
    } else if (Date.now() - this.awaySince > AWAY_MS) void this.refresh();
    else this.follow();
  };

  // ─── In step with the host ─────────────────────────────────────────────────

  refresh(): Promise<void> {
    if (!this.url) return Promise.resolve();
    if (this.reading) this.readAgain = true;
    return this.reading ??= this.readNow().finally(() => { this.reading = undefined; });
  }

  private async readNow(): Promise<void> {
    do {
      this.readAgain = false;
      try {
        const found = await findTerminal(this.address ?? this.url!, { fetch: this.fetch });
        if (found) this.take(found.terminal, found.address);
        else this.lose("missing");
      } catch {
        // What is on the screen already is better than nothing.
        if (!this.terminal) this.lose("failed");
      }
    } while (this.readAgain);
    this.follow();
  }

  private lose(state: "missing" | "failed"): void {
    this.state = state;
    this.terminal = undefined;
    this.unfollow();
    this.changed();
  }

  /** Show what the host sent, unless something newer is there already. */
  private take(terminal: TerminalObject, address = this.address): void {
    const before = this.terminal;
    if (before && terminal.revision < before.revision) return;
    // Only a reading gives a full screen as a card.
    if (terminal.document.layers && !terminal.document.tabs) return void this.refresh();
    this.address = address;
    this.terminal = address ? withOwnLinks(terminal, address) : terminal;
    this.state = "ready";
    this.stream = this.terminal.links.stream ?? (isWorking(terminal) ? this.stream : undefined);
    // The tab that was answered opens by itself. Until then the person's own choice stays.
    if (before && terminal.answers.length > before.answers.length) this.chosen = undefined;
    this.changed();
  }

  private follow(): void {
    if (this.options.follow === false || this.following || !this.listeners.size || globalThis.document?.hidden) return;
    const following = this.following = new AbortController();
    void this.keepUp(following.signal).finally(() => { if (this.following === following) this.following = undefined; });
  }

  private unfollow(): void {
    this.following?.abort();
    this.following = undefined;
  }

  private async keepUp(signal: AbortSignal): Promise<void> {
    let wait = FIRST_WAIT_MS;
    while (!signal.aborted && this.terminal && (this.stream || isWorking(this.terminal))) {
      const heard = this.stream
        ? await listen({
          address: this.stream, seen: this.terminal.revision, fetch: this.fetch, signal,
          heard: (terminal) => { wait = FIRST_WAIT_MS; if (!signal.aborted) this.take(terminal); },
        })
        : "none";
      if (heard === "over" || signal.aborted) return;
      await pause(heard === "none" ? LOOK_MS : wait, signal);
      wait = heard === "closed" ? FIRST_WAIT_MS : Math.min(wait * 2, LONGEST_WAIT_MS);
      if (!signal.aborted && (heard === "none" || heard === "refused")) await this.refresh();
    }
  }

  // ─── What the person does ──────────────────────────────────────────────────

  given(tab: string, input: TerminalInput): Given {
    const own = this.givens.get(inputName(tab, input.id)) ?? givenAtFirst(input);
    // The agent may have taken an option away since.
    return "chosen" in own ? { ...own, chosen: own.chosen.filter((id) => input.options?.some((option) => option.id === id)) } : own;
  }

  put(tab: string, input: TerminalInput, given: Given): void {
    if (!this.terminal?.links.acts) return;
    const name = inputName(tab, input.id);
    this.givens.set(name, "place" in given ? { place: placeAs(input.precision, given.place) } : given);
    // What was said of all of them goes with the last one.
    if (this.problems.delete(name) && !this.inputsOf(tab).some(({ id }) => this.problems.has(inputName(tab, id)))) this.says.delete(tab);
    this.changed();
  }

  choose(tab: string): void {
    this.chosen = tab;
    this.changed();
  }

  press(tab: string, button: TerminalButton, item?: string): void {
    if (!this.canAct() || button.unavailable !== undefined) return;
    if (button.confirm === undefined) return void this.tapped(tab, button, item);
    this.asking = buttonName(tab, button.id, item);
    this.askedAt = Date.now();
    this.changed();
  }

  sure(tab: string, button: TerminalButton, item?: string): void {
    if (!this.canAct() || this.asking !== buttonName(tab, button.id, item) || Date.now() - this.askedAt < SAME_TAP_MS) return;
    void this.tapped(tab, button, item);
  }

  back(): void {
    this.asking = undefined;
    this.changed();
  }

  tap(tab: string, item: string): void {
    if (this.canAct()) void this.send(tab, { act: "tap", tab, item }, buttonName(tab, "", item));
  }

  retry(): void {
    this.state = "loading";
    this.changed();
    void this.refresh();
  }

  add(tab: string, input: TerminalInput, files: Iterable<File>): void {
    void this.upload(tab, input, [...files]);
  }

  share(tab: string, input: TerminalInput): void {
    if (!this.terminal?.links.acts) return;
    const failed = () => { this.wrong(tab, input.id, this.words.no_location); };
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation) return failed();
    geolocation.getCurrentPosition(
      ({ coords }) => { this.put(tab, input, { place: { lat: coords.latitude, lng: coords.longitude, accuracy_m: coords.accuracy } }); },
      failed, { enableHighAccuracy: input.precision === "exact", timeout: 20_000 },
    );
  }

  private canAct(): boolean {
    return this.terminal?.links.acts !== undefined && this.pressed === undefined;
  }

  private async upload(tab: string, input: TerminalInput, files: ReadonlyArray<File>): Promise<void> {
    for (const file of files) {
      const address = this.terminal?.links.files;
      if (!address) return;
      this.tell(tab, say(this.words.uploading, { name: file.name }));
      const { file: id, error } = await sendFile(address, file, this.fetch);
      this.says.delete(tab);
      if (!id) return this.wrong(tab, input.id, error ?? this.words.offline);
      const before = this.given(tab, input);
      const kept = input.multiple && "chosen" in before ? before : { chosen: [], added: [] };
      this.givens.set(inputName(tab, input.id), { chosen: kept.chosen, added: [...kept.added, { id, name: file.name }] });
      this.problems.delete(inputName(tab, input.id));
      this.changed();
    }
  }

  private tapped(tab: string, button: TerminalButton, item: string | undefined): Promise<void> {
    const act = { act: "tap" as const, tab, button: button.id };
    const name = buttonName(tab, button.id, item);
    if (item !== undefined) return this.send(tab, { ...act, item }, name);
    const inputs: Record<string, unknown> = {};
    const secrets: Record<string, string> = {};
    for (const input of this.inputsOf(tab)) {
      const given = this.given(tab, input);
      if (input.kind !== "secret") inputs[input.id] = valueOf(input, given);
      else if ("text" in given && given.text) secrets[input.id] = given.text;
    }
    return this.send(tab, { ...act, inputs, ...(Object.keys(secrets).length ? { secrets } : {}) }, name);
  }

  private async send(tab: string, act: TerminalAct, name: string): Promise<void> {
    const { links, revision } = this.terminal!;
    this.asking = undefined;
    this.pressed = name;
    this.problems.clear();
    this.says.clear();
    this.tell(tab, this.words.sending);
    const reply = await deliver(links.acts!, { key: newKey(), revision, acts: [act] }, this.fetch);
    this.pressed = undefined;
    this.says.clear();
    if (typeof reply === "string") {
      if (reply === "gone") void this.refresh();
      else this.tell(tab, this.words[reply], true);
      return this.changed();
    }
    if (reply.outcome === "answered") {
      for (const { id } of this.inputsOf(tab)) this.givens.delete(inputName(tab, id));
    } else if (reply.outcome === "invalid") this.showProblems(tab, reply.problems ?? []);
    else if (reply.outcome === "sign_in") this.tell(tab, this.words.sign_in_first, true, reply.sign_in_url);
    // Too late: how it was answered says more than a message.
    else if (reply.outcome !== "done" && (reply.terminal.links.acts || !reply.terminal.answers.length)) {
      this.tell(tab, reply.outcome === "changed" ? this.words.changed : this.words.unchanged, true);
    }
    // Signing in may be asked of one button only, and the reply then says nothing new.
    if (reply.outcome !== "sign_in") this.take(reply.terminal);
    this.changed();
    this.follow();
  }

  private inputsOf(tab: string): ReadonlyArray<TerminalInput> {
    return this.terminal?.document.tabs?.find((one) => one.id === tab)?.inputs ?? [];
  }

  private showProblems(tab: string, problems: ReadonlyArray<InputProblem>): void {
    const known = new Set(this.inputsOf(tab).map((input) => input.id));
    for (const { input, problem } of problems) {
      const name = inputName(tab, input);
      if (known.has(input)) this.problems.set(name, [this.problems.get(name), problem].filter(Boolean).join(" "));
    }
    this.tell(tab, problems.filter(({ input }) => !known.has(input)).map(({ problem }) => problem).join(" ") || this.words.invalid, true);
  }

  private wrong(tab: string, input: string, problem: string): void {
    this.problems.set(inputName(tab, input), problem);
    this.changed();
  }

  private tell(tab: string, text: string, wrong = false, signIn?: string): void {
    const href = signIn && URL.canParse(signIn, this.address) ? new URL(signIn, this.address) : undefined;
    const link = href && /^https?:$/.test(href.protocol) ? { link: { href: href.href, label: this.words.sign_in } } : {};
    this.says.set(tab, { text, wrong, ...link });
    this.changed();
  }
}

/** Whether what a button does is still being carried out. */
const isWorking = ({ answers }: TerminalObject): boolean => answers.some(({ action }) => action?.state === "pending" || action?.state === "running");
