// The terminals of one agent: opening and changing them, giving each reader
// what they may see, and carrying out what people do.

import { withoutPlaces } from "./act";
import { Acting, type Acted } from "./acting";
import { Delivery } from "./delivery";
import { Designer, pictureRule, type Design, type NoDesign } from "./design";
import type { DataFields, TerminalInput, TerminalProblem } from "./document";
import { DEFAULT_EXPIRY, expiryTime } from "./expiry";
import type { StoredFile, TerminalOpened, TerminalsConfig } from "./host";
import { KeptTerminals, pause, type TerminalFields } from "./kept";
import { personLine } from "./note";
import { panelsOf, presentTerminal } from "./present";
import type { TerminalSource } from "./read";
import { lostWith, type CacheDesign } from "./needs";
import { readRows, sameRows } from "./rows";
import type { TerminalFilter } from "./store";
import { readTemplate, type TerminalTemplate } from "./template";
import { isCalling, type ActReply, type ActRequest, type AnswerVia, type StoredTerminal, type TerminalObject, type TerminalReader, type TerminalStatus } from "./terminal";
import { idOf, newToken, sameToken } from "./tokens";

/** Files people can give one terminal. */
const MOST_FILES = 100;

/** How many things that open terminals would lose are named. */
const MOST_LOST = 10;

/** How often to look whether a call another process is making has ended. */
const LOOK_AGAIN_MS = 1_000;

const ENDED: Readonly<Record<Exclude<TerminalStatus, "open">, string>> = {
  resolved: "It has its answer", expired: "Its time has run out", cancelled: "It was closed",
};

export class UnknownTerminalError extends Error {
  constructor(readonly id: string) {
    super(`There is no terminal "${id}".`);
    this.name = "UnknownTerminalError";
  }
}

/** By its name, because the terminals can be in another process, and the error one that a client made. */
export function isUnknownTerminal(error: unknown): boolean {
  return error instanceof Error && error.name === "UnknownTerminalError";
}

/** An answer somebody gave in words, as the agent understood it. */
export interface SpokenAnswer {
  readonly tab?: string;
  readonly button?: string;
  readonly inputs?: DataFields;
}

export interface SpokenAnswerOptions {
  /** Whether they said it or wrote it. Written when left out. */
  readonly via?: Exclude<AnswerVia, "tap">;
  /** Stop waiting for what comes of the answer. The agent is then woken with it like for any other. */
  readonly signal?: AbortSignal;
}

/** What came of an answer in words. */
export interface SpokenAnswerResult extends Acted {
  /** Once the terminal has its answer: what the agent would have been woken with. It isn't woken, because this tells it. */
  readonly note?: string;
}

/** The part a web server needs, which can run in another process than the agent. */
export interface TerminalBackend {
  /** The terminal behind a link, and its address. Undefined when there is none, or its link was withdrawn. */
  find(token: string): Promise<{ readonly terminal: StoredTerminal; readonly url: string } | undefined>;
  /** What one reader gets. */
  read(id: string, reader: TerminalReader): Promise<TerminalObject>;
  /** Carry out what a person did. */
  act(id: string, request: ActRequest, reader: TerminalReader): Promise<ActReply>;
  /** Hear of each change people can see, after the version of the terminal that is given. Returns a function that stops it. */
  watch(terminal: Pick<StoredTerminal, "id" | "revision">, listener: (terminal: StoredTerminal) => void): () => void;
  /** Keep a file somebody gives. Returns its id, or why it wasn't taken. */
  keepFile(id: string, file: StoredFile, reader: TerminalReader): Promise<{ readonly file: string } | { readonly problem: string }>;
  /** A file that the terminal shows. */
  readFile(id: string, file: string): Promise<StoredFile | null>;
}

export interface AgentTerminals extends TerminalBackend {
  readonly agent: string;
  open(source: TerminalSource, options?: { readonly meta?: DataFields }): Promise<TerminalOpened>;
  /** Change an open terminal by the parts that differ. */
  update(id: string, source: TerminalSource): Promise<TerminalOpened>;
  /** Close a terminal that needs no answer any more. False when it had ended already. */
  close(id: string): Promise<boolean>;
  get(id: string): Promise<StoredTerminal | undefined>;
  list(filter?: Pick<TerminalFilter, "status">): Promise<StoredTerminal[]>;
  /** A terminal as the agent is told of it. An answer in words is held against what it saw here. */
  check(id: string): Promise<StoredTerminal | undefined>;
  /** Answer for a person who spoke or wrote. `reader` says who they are. Resolves when the button's action has run. */
  answer(id: string, spoken: SpokenAnswer, reader: TerminalReader, options?: SpokenAnswerOptions): Promise<SpokenAnswerResult>;
  templates(): Promise<ReadonlyArray<TerminalTemplate>>;
  /** Keep a design under a name, to be filled again with other data. Returns why it wasn't kept, or nothing. */
  saveTemplate(template: TerminalTemplate): Promise<ReadonlyArray<TerminalProblem>>;
  /**
   * What open terminals would lose if a cache had this design, in sentences for
   * the agent. An application gives it to `createCaches` as `checkDesign`, so
   * that a design which breaks a terminal is refused.
   */
  checkDesign(design: CacheDesign): Promise<ReadonlyArray<string>>;
  /** Take the link of a terminal away. Nobody can open it by its address again. */
  withdraw(id: string): Promise<boolean>;
  /**
   * Make the calls that wait on a terminal, for a host whose other process
   * hears of the answers. Resolves with the terminal once none is left or
   * `signal` of the configuration has aborted, and says nothing to the agent.
   * Undefined when there is no such terminal.
   */
  makeCalls(id: string): Promise<StoredTerminal | undefined>;
  /**
   * Say that the process which was making a call of this terminal has stopped.
   * Nobody knows how that call ended, and the others can go on at once. Without
   * this they wait until the process has been silent for a while.
   */
  giveUpCalls(id: string): Promise<void>;
  /** Go on with whatever an earlier process left: taps, actions, answers the agent wasn't told of, records that changed. */
  resume(): Promise<void>;
  /** Resolves when nothing is going on in the background. */
  idle(): Promise<void>;
  /** Stop everything that runs in the background. What is left is done after the next `resume`. */
  stop(): void;
}

export function createTerminals(config: TerminalsConfig): AgentTerminals {
  return new Terminals(config);
}

class Terminals implements AgentTerminals {
  readonly agent: string;
  private readonly now: () => Date;
  private readonly kept: KeptTerminals;
  private readonly designer: Designer;
  private readonly acting: Acting;
  private readonly delivery: Delivery;
  private readonly refreshing = new Map<string, { again: boolean; work: Promise<void> }>();
  private readonly background = new Set<Promise<unknown>>();
  private readonly stopWatching?: () => void;

  constructor(private readonly config: TerminalsConfig) {
    this.agent = config.agent;
    this.now = config.now ?? (() => new Date());
    this.kept = new KeptTerminals({
      store: config.store,
      now: this.now,
      changed: (terminal, before, shown) => this.changed(terminal, before, shown),
      finish: async (terminal) => { await this.acting.finish(terminal); },
    });
    this.designer = new Designer(config, this.now);
    this.acting = new Acting(this.kept, config, this.now);
    this.delivery = new Delivery(this.kept, config, this.now);
    // The cache waits for nobody here: a tap that writes holds its terminal until the write is done.
    this.stopWatching = config.caches?.watch(({ cache }) => { this.refresh(cache); });
  }

  // ─── What the agent does ───────────────────────────────────────────────────

  async open(source: TerminalSource, { meta }: { readonly meta?: DataFields } = {}): Promise<TerminalOpened> {
    const design = await this.designer.create(source);
    if (!design.ok) return design;
    const now = this.now();
    for (;;) {
      const token = newToken();
      const terminal: StoredTerminal = {
        id: await idOf(token), token, agent: this.agent,
        ...described(design),
        status: "open", revision: 1, told: 1, created_at: now.toISOString(), expires_at: this.expiry(design, now),
        answers: [], changes: [], changes_from: 1, requests: {},
        ...(this.config.meta || meta ? { meta: { ...this.config.meta, ...meta } } : {}),
      };
      if (await this.config.store.create(terminal)) return { ok: true, terminal, url: this.config.link(terminal), leftOut: design.leftOut };
    }
  }

  async update(id: string, source: TerminalSource): Promise<TerminalOpened> {
    await this.owned(id);
    const changed = await this.kept.change<Design | NoDesign>(id, async (terminal) => {
      if (terminal.status !== "open") return { result: ended(terminal.status) };
      const design = await this.designer.change(terminal, source);
      if (!design.ok) return { result: design };
      return {
        fields: { ...described(design), told: terminal.revision + 1, ...(design.renewed ? { expires_at: this.expiry(design, this.now()) } : {}) },
        by: "agent",
        result: design,
      };
    });
    if (!changed) throw new UnknownTerminalError(id);
    const { terminal, result } = changed;
    return result.ok ? { ok: true, terminal, url: this.config.link(terminal), leftOut: result.leftOut } : result;
  }

  async close(id: string): Promise<boolean> {
    await this.owned(id);
    const closed = await this.kept.change(id, (terminal) => terminal.status === "open"
      ? {
        fields: {
          status: "cancelled" as const, ended_at: this.now().toISOString(), raised: undefined,
          ...(terminal.state ? { state: withoutPlaces(terminal, terminal.state) } : {}),
        },
        result: true,
      }
      : { result: false });
    return closed?.result ?? false;
  }

  async check(id: string): Promise<StoredTerminal | undefined> {
    if (!await this.get(id)) return undefined;
    const checked = await this.kept.change(id, (terminal) => terminal.status === "open" && terminal.changes.some((change) => change.revision > terminal.told)
      ? { fields: { told: terminal.revision + 1 }, result: undefined }
      : { result: undefined });
    return checked?.terminal;
  }

  async answer(id: string, spoken: SpokenAnswer, reader: TerminalReader, { via = "words", signal }: SpokenAnswerOptions = {}): Promise<SpokenAnswerResult> {
    const { told } = await this.owned(id);
    let note: string | undefined;
    let noted!: () => void;
    const done = new Promise<void>((resolve) => { noted = resolve; });
    const stopListening = this.delivery.instead(id, (text) => { note = text; noted(); });
    signal?.addEventListener("abort", noted, { once: true });
    try {
      const acted = await this.acting.act(id, { key: `${via}:${newToken()}`, revision: told, acts: [{ act: "tap", ...spoken }] }, reader, via);
      if (!acted) throw new UnknownTerminalError(id);
      if (acted.outcome === "answered" && acted.terminal.status === "resolved" && !signal?.aborted) await done;
      return { ...acted, ...(note === undefined ? {} : { note }) };
    } finally {
      stopListening();
      signal?.removeEventListener("abort", noted);
    }
  }

  templates(): Promise<ReadonlyArray<TerminalTemplate>> {
    return this.designer.templates();
  }

  async saveTemplate(given: TerminalTemplate): Promise<ReadonlyArray<TerminalProblem>> {
    const { savedTemplates, templates = [], agent } = this.config;
    if (!savedTemplates) return [{ at: "", problem: "There is nowhere to keep templates here." }];
    const read = readTemplate(given);
    if ("problems" in read) return read.problems;
    const { template } = read;
    if (templates.some((one) => one.template === template.template)) return [{ at: "template", problem: `The application has a template "${template.template}" of its own. Choose another name.` }];
    const problems = await this.designer.problemsOf(template);
    if (!problems.length) await savedTemplates.put(agent, template);
    return problems;
  }

  async checkDesign(design: CacheDesign): Promise<ReadonlyArray<string>> {
    const { caches } = this.config;
    if (!caches) return [];
    const lost = (await Promise.all((await this.list({ status: "open" })).map((terminal) => lostWith(design, terminal, caches)))).flat();
    if (!lost.length) return [];
    const more = lost.length - MOST_LOST;
    return [...lost.slice(0, MOST_LOST), `${more > 0 ? `There are ${more} more like these. ` : ""}Keep what the terminals need, or change or close them first.`];
  }

  // ─── What people see and do ────────────────────────────────────────────────

  async get(id: string): Promise<StoredTerminal | undefined> {
    const terminal = await this.kept.get(id);
    return terminal?.agent === this.agent ? terminal : undefined;
  }

  async list(filter: Pick<TerminalFilter, "status"> = {}): Promise<StoredTerminal[]> {
    const listed = await this.config.store.list({ agent: this.agent, ...filter });
    const now = this.now().getTime();
    // Time runs out by itself, so the ones it ran out for are put away before they are given.
    const terminals = await Promise.all(listed.map((terminal) => terminal.status === "open" && Date.parse(terminal.expires_at) <= now ? this.kept.get(terminal.id) : terminal));
    return terminals.filter((terminal): terminal is StoredTerminal => terminal !== undefined && (filter.status === undefined || terminal.status === filter.status));
  }

  async find(token: string): Promise<{ readonly terminal: StoredTerminal; readonly url: string } | undefined> {
    const terminal = await this.get(await idOf(token));
    return terminal && !terminal.withdrawn && sameToken(terminal.token, token) ? { terminal, url: this.config.link(terminal) } : undefined;
  }

  async read(id: string, reader: TerminalReader): Promise<TerminalObject> {
    return this.present(await this.owned(id), reader);
  }

  private present(terminal: StoredTerminal, reader: TerminalReader): TerminalObject {
    const { files, describeAction, shownAs = {}, pictures } = this.config;
    const url = this.config.link(terminal);
    return presentTerminal(terminal, reader, {
      url, agent: shownAs, takesFiles: files !== undefined, allowsPicture: pictureRule(pictures),
      ...(describeAction ? { describe: describeAction } : {}),
      ...(files ? { fileUrl: (file: string) => `${url}/files/${encodeURIComponent(file)}` } : {}),
    });
  }

  async act(id: string, request: ActRequest, reader: TerminalReader): Promise<ActReply> {
    await this.owned(id);
    const acted = await this.acting.act(id, request, reader, "tap");
    if (!acted) throw new UnknownTerminalError(id);
    const { outcome, problems, terminal } = acted;
    return {
      outcome, terminal: this.present(terminal, reader),
      ...(problems ? { problems } : {}),
      ...(outcome === "sign_in" && reader.sign_in_url ? { sign_in_url: reader.sign_in_url } : {}),
    };
  }

  watch(terminal: Pick<StoredTerminal, "id" | "revision">, listener: (terminal: StoredTerminal) => void): () => void {
    return this.kept.watch(terminal, listener);
  }

  async withdraw(id: string): Promise<boolean> {
    if (!await this.get(id)) return false;
    await this.kept.change(id, (terminal) => terminal.withdrawn ? { result: undefined } : { fields: { withdrawn: true }, result: undefined });
    return true;
  }

  // ─── Files ─────────────────────────────────────────────────────────────────

  async keepFile(id: string, file: StoredFile, reader: TerminalReader): Promise<{ readonly file: string } | { readonly problem: string }> {
    const terminal = await this.owned(id);
    const { files } = this.config;
    const asked = panelsOf(terminal.document).flatMap((panel) => panel.inputs ?? []).filter((input) => input.kind === "file");
    if (!files || !asked.length || reader.access !== "full" || terminal.status !== "open") return { problem: "Files can't be added here." };
    if (!asked.some((input) => accepts(input, file))) return { problem: "This kind of file isn't taken here." };
    if (Object.keys(terminal.files ?? {}).length >= MOST_FILES) return { problem: "There are too many files here already." };
    const kept = await files.keep(file, terminal);
    await this.kept.change(id, (now) => ({
      fields: { files: { ...now.files, [kept]: { name: file.name ?? "", type: file.type, size: file.bytes.length } } }, result: undefined,
    }));
    return { file: kept };
  }

  async readFile(id: string, file: string): Promise<StoredFile | null> {
    const terminal = await this.owned(id);
    // What people gave is for the agent. Only what the document itself shows can be opened.
    const shown = panelsOf(terminal.document).some((panel) =>
      panel.files?.some((one) => one.file === file) || panel.images?.some((one) => one.file === file)
      || panel.inputs?.some((input) => input.kind === "file" && input.options?.some((option) => option.id === file)));
    return shown ? await this.config.files?.read(file, terminal) ?? null : null;
  }

  // ─── In the background ─────────────────────────────────────────────────────

  async makeCalls(id: string): Promise<StoredTerminal | undefined> {
    if (!this.config.actions?.run) throw new Error("There is no `actions.run` here to make the calls of buttons with.");
    for (;;) {
      if (!await this.get(id)) return undefined;
      await this.delivery.deliver(id);
      const terminal = await this.get(id);
      if (!terminal?.answers.some(isCalling) || this.config.signal?.aborted) return terminal;
      // Another process is at one of them, or was when it stopped.
      await pause(LOOK_AGAIN_MS);
    }
  }

  async giveUpCalls(id: string): Promise<void> {
    if (await this.get(id)) await this.delivery.giveUp(id);
  }

  async resume(): Promise<void> {
    const { store, agent, caches } = this.config;
    for (const terminal of await store.list({ agent, work: true })) {
      const { id, claim } = terminal;
      if (claim) this.run(`finishing a tap on the terminal ${id}`, async () => { await this.kept.free(id); });
      this.delivery.after(terminal);
    }
    if (caches) for (const cache of new Set((await store.list({ agent, status: "open" })).flatMap((terminal) => cachesOf(terminal)))) this.refresh(cache);
  }

  async idle(): Promise<void> {
    while (this.background.size) await Promise.all(this.background);
    await this.delivery.idle();
  }

  stop(): void {
    this.stopWatching?.();
    this.delivery.stop();
    this.kept.stop();
  }

  private changed(terminal: StoredTerminal, before: StoredTerminal, shown: boolean): void {
    if (shown) this.config.changed?.(terminal);
    if (terminal.answers.length > before.answers.length) this.answered(terminal);
    if (terminal.status !== before.status || terminal.answers.length !== before.answers.length || terminal.raised !== before.raised) this.delivery.after(terminal);
  }

  private answered(terminal: StoredTerminal): void {
    const answer = terminal.answers.at(-1)!;
    const button = panelsOf(terminal.document).find((panel) => panel.id === answer.tab)?.buttons?.find((one) => one.id === answer.button);
    this.run("passing an answer on", async () => {
      await this.config.answered?.({ terminal, answer, ...(button?.quiet ? {} : { line: personLine(terminal, answer) }) });
    });
  }

  /** Run the queries on a cache again for every open terminal that shows it. A change during that is followed by another round. */
  private refresh(cache: string): void {
    const running = this.refreshing.get(cache);
    if (running) { running.again = true; return; }
    const state = { again: true, work: Promise.resolve() };
    this.refreshing.set(cache, state);
    this.run(`reading the records of the cache ${cache}`, async () => {
      try {
        while (state.again) {
          state.again = false;
          for (const terminal of await this.config.store.list({ agent: this.agent, status: "open" })) {
            // One that can't be read keeps none of the others from being read.
            if (cachesOf(terminal).includes(cache)) await this.refreshRows(terminal.id).catch((error: unknown) => { this.failed(error, `reading the records of the terminal ${terminal.id}`); });
          }
        }
      } finally {
        this.refreshing.delete(cache);
      }
    });
  }

  private async refreshRows(id: string): Promise<void> {
    await this.kept.change(id, async (terminal) => {
      if (terminal.status !== "open") return { result: undefined };
      const read = await readRows(terminal, this.config.caches!, (error) => { this.failed(error, `reading the records of the terminal ${id}`); });
      const rows = sameRows(terminal.rows, read);
      return rows === terminal.rows ? { result: undefined } : { fields: { rows }, by: "cache", result: undefined };
    });
  }

  private run(doing: string, work: () => Promise<void>): void {
    const running: Promise<void> = work()
      .catch((error: unknown) => { this.failed(error, doing); })
      .finally(() => { this.background.delete(running); });
    this.background.add(running);
  }

  private failed(error: unknown, doing: string): void {
    if (this.config.failed) this.config.failed(error, doing);
    else console.error(`Failed while ${doing}:`, error);
  }

  private async owned(id: string): Promise<StoredTerminal> {
    const terminal = await this.get(id);
    if (!terminal) throw new UnknownTerminalError(id);
    return terminal;
  }

  private expiry(design: Design, now: Date): string {
    return expiryTime(design.document.expires ?? DEFAULT_EXPIRY, now)!.toISOString();
  }
}

/** Every field a description decides, so that one it no longer has goes. */
function described({ document, state, stack, rows, data, template }: Design): TerminalFields & Pick<StoredTerminal, "document"> {
  return { document, state, stack, rows, data, template };
}

function ended(status: Exclude<TerminalStatus, "open">): NoDesign {
  const problem: TerminalProblem = { at: "", problem: `${ENDED[status]}, so it can't be changed. Open a new one.` };
  return { ok: false, problems: [problem], leftOut: [] };
}

function cachesOf(terminal: StoredTerminal): string[] {
  return Object.values(terminal.document.rows ?? {}).map((rows) => rows.cache);
}

/** Whether an input takes this kind of file: `image/*`, `application/pdf` or `.pdf`. */
function accepts(input: TerminalInput, file: StoredFile): boolean {
  const type = file.type.toLowerCase().split(";", 1)[0]!.trim();
  return !input.accept?.length || input.accept.some((accepted) => {
    const kind = accepted.trim().toLowerCase();
    if (kind.startsWith(".")) return file.name?.toLowerCase().endsWith(kind) ?? false;
    return kind === "*/*" || kind === type || (kind.endsWith("/*") && type.startsWith(kind.slice(0, -1)));
  });
}
