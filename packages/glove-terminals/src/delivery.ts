// What happens after a tap: the call its button makes, and telling the agent.
//
// Each step is stored before it is taken, so a process that stops halfway
// leaves behind how far it got, and another one goes on from there. While a
// process is at it, it says so again and again. One that no longer does has
// stopped.

import type { ActionResult, TerminalActions, TerminalsConfig } from "./host";
import { unref, type KeptTerminals } from "./kept";
import { answerNote, raisedNote } from "./note";
import { isCalling, type AnswerAction, type RecordedAnswer, type StoredTerminal } from "./terminal";

/** Events are held this long, so that a few in a row reach the agent as one. */
const HELD_MS = 1_500;
/** How often to look whether another process has told the agent, for somebody here who waits to hear it. */
const LISTENING_MS = 1_000;
/** How long a process may be silent before another one takes over. */
const SILENT_MS = 90_000;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 30 * 60_000;
const MOST_NOTE = 2_000;

export class Delivery {
  private readonly work = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, { readonly at: number; readonly timer: ReturnType<typeof setTimeout> }>();
  private readonly failures = new Map<string, number>();
  private readonly listening = new Map<string, (note: string | undefined) => void>();
  private stopped = false;

  constructor(
    private readonly kept: KeptTerminals,
    private readonly config: TerminalsConfig,
    private readonly now: () => Date,
  ) {}

  /** Do what a change left to do. Events wait a moment for others. */
  after(terminal: StoredTerminal): void {
    if (this.isDue(terminal)) void this.deliver(terminal.id);
    else if (this.config.tell && terminal.raised?.length) this.later(terminal.id, HELD_MS);
  }

  /** Do everything a terminal still waits for. One at a time for each terminal. Never rejects. */
  deliver(id: string): Promise<void> {
    const before = this.work.get(id) ?? Promise.resolve();
    const work = before.then(() => this.carryOn(id)).then(
      () => { this.failures.delete(id); },
      (error: unknown) => {
        const failures = this.failures.get(id) ?? 0;
        this.failures.set(id, failures + 1);
        this.later(id, Math.min(FIRST_RETRY_MS * 4 ** failures, LONGEST_RETRY_MS));
        this.failed(error, `telling the agent of the terminal ${id}`);
      },
    ).finally(() => { if (this.work.get(id) === work) this.work.delete(id); });
    this.work.set(id, work);
    return work;
  }

  /**
   * Give the note to `listener` instead of waking the agent, should this
   * terminal have its answer now. Undefined when this is stopped first, or
   * another process told the agent. Returns a function that takes it back.
   */
  instead(id: string, listener: (note: string | undefined) => void): () => void {
    this.listening.set(id, listener);
    return () => { if (this.listening.get(id) === listener) this.listening.delete(id); };
  }

  /** Whoever was making a call of this terminal has stopped. It may have happened, so it isn't tried again. */
  async giveUp(id: string): Promise<void> {
    const given = await this.kept.change(id, (terminal) => {
      const running = terminal.answers.find(({ action }) => action?.state === "running");
      return running ? { fields: { ...this.withAction(terminal, running.tab, { state: "unknown" }), busy_until: undefined }, result: undefined } : { result: undefined };
    });
    if (given) this.after(given.terminal);
  }

  /** Resolves when nothing is being delivered. */
  async idle(): Promise<void> {
    while (this.work.size) await Promise.all(this.work.values());
  }

  stop(): void {
    this.stopped = true;
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const listener of this.listening.values()) listener(undefined);
    this.listening.clear();
  }

  /** Nothing begins here any more. */
  private get isOver(): boolean {
    return this.stopped || this.config.signal?.aborted === true;
  }

  /** Whether something waits that this process does. The rest is left for the one that does it. */
  private isDue(terminal: StoredTerminal): boolean {
    const { run, handOver } = this.config.actions ?? {};
    return this.isUntold(terminal) || ((run ?? (terminal.wake ? undefined : handOver)) !== undefined && terminal.answers.some(isCalling));
  }

  private isUntold({ id, wake }: StoredTerminal): boolean {
    return wake !== undefined && wake.state !== "done" && (this.config.wake !== undefined || this.listening.has(id));
  }

  private async carryOn(id: string): Promise<void> {
    for (;;) {
      const terminal = await this.kept.get(id);
      if (!terminal || this.isOver) return;
      if (this.isDue(terminal)) {
        const waits = terminal.busy_until === undefined ? 0 : Date.parse(terminal.busy_until) - this.now().getTime();
        // Another process is at it. Look again when it should have spoken.
        if (waits > 0) return this.later(id, this.listening.has(id) ? Math.min(waits, LISTENING_MS) : waits);
        if (!await this.nextStep(terminal)) return;
      } else {
        if (terminal.wake?.state === "done") this.listening.get(id)?.(undefined);
        if (this.config.tell && terminal.raised?.length && terminal.status !== "resolved") await this.tell(terminal, this.config.tell);
        return;
      }
    }
  }

  /** The next action, or once there is none, the agent. False when there is nothing to do before something else happens. */
  private async nextStep(terminal: StoredTerminal): Promise<boolean> {
    const { run, handOver } = this.config.actions ?? {};
    const action = terminal.answers.find(isCalling);
    if (action && run) {
      await this.act(terminal.id, action, run);
      return true;
    }
    if (this.isUntold(terminal)) await this.wake(terminal.id);
    else if (action) await handOver?.(terminal);
    return false;
  }

  private async act(id: string, { tab }: RecordedAnswer, run: NonNullable<TerminalActions["run"]>): Promise<void> {
    const began = await this.kept.change(id, (terminal) => {
      const state = terminal.answers.find((answer) => answer.tab === tab)?.action?.state;
      if (state === "pending") return { fields: { ...this.withAction(terminal, tab, { state: "running" }), busy_until: this.untilSilent() }, result: "run" as const };
      // It was running when its process stopped. It may have happened, so it isn't tried again.
      if (state === "running") return { fields: { ...this.withAction(terminal, tab, { state: "unknown" }), busy_until: undefined }, result: "left" as const };
      return { result: undefined };
    });
    if (began?.result !== "run") return;
    const answer = began.terminal.answers.find((one) => one.tab === tab)!;
    const { signal } = this.config;
    const { ok, note } = await this.speaking(id, () => run(answer.call!, { terminal: began.terminal, answer, ...(signal ? { signal } : {}) })
      .catch((error: unknown): ActionResult => ({ ok: false, note: error instanceof Error ? error.message : String(error) })));
    const said = note?.trim();
    const ended: AnswerAction = !ok && signal?.aborted
      ? { state: "unknown" }
      : { state: ok ? "done" : "failed", ...(said ? { note: said.length > MOST_NOTE ? `${said.slice(0, MOST_NOTE)}…` : said } : {}) };
    await this.kept.change(id, (terminal) => ({ fields: { ...this.withAction(terminal, tab, ended), busy_until: undefined }, result: undefined }));
  }

  private async wake(id: string): Promise<void> {
    const began = await this.kept.change(id, ({ wake }) => wake && wake.state !== "done"
      ? { fields: { wake: { state: "waking" as const, at: this.now().toISOString(), attempts: wake.attempts + 1 }, busy_until: this.untilSilent() }, result: true }
      : { result: false });
    if (!began?.result) return;
    const { terminal } = began;
    const ended = (state: "pending" | "done") => this.kept.change(id, ({ wake }) => ({
      fields: { wake: { state, at: this.now().toISOString(), attempts: wake?.attempts ?? 1 }, busy_until: undefined },
      result: undefined,
    }));
    let told = true;
    try {
      await this.speaking(id, async () => {
        // An earlier try may have reached the agent before it failed.
        if (terminal.wake!.attempts > 1 && await this.config.wasWoken?.(terminal)) return;
        const listener = this.listening.get(id);
        this.listening.delete(id);
        if (listener) listener(answerNote(terminal));
        else if (this.config.wake) await this.config.wake(terminal, answerNote(terminal));
        // Whoever was listening has gone, and telling the agent is for another process.
        else told = false;
      });
    } catch (error) {
      await ended("pending");
      throw error;
    }
    await ended(told ? "done" : "pending");
  }

  private async tell(terminal: StoredTerminal, tell: NonNullable<TerminalsConfig["tell"]>): Promise<void> {
    const raised = terminal.raised!;
    await tell(terminal, { id: `${terminal.id}:${raised.at(-1)!.at}`, note: raisedNote(terminal, raised), raised });
    const told = (event: string, at: string) => raised.some((one) => one.event === event && one.at === at);
    await this.kept.change(terminal.id, (now) => {
      const left = now.raised?.filter((one) => !told(one.event, one.at));
      return { fields: { raised: left?.length ? left : undefined }, result: undefined };
    });
  }

  /** Say that this process is still at it for as long as `work` takes. */
  private async speaking<T>(id: string, work: () => Promise<T>): Promise<T> {
    const timer = setInterval(() => {
      this.kept.change(id, ({ busy_until }) => busy_until === undefined ? { result: undefined } : { fields: { busy_until: this.untilSilent() }, result: undefined })
        .catch((error: unknown) => this.failed(error, `keeping the terminal ${id}`));
    }, SILENT_MS / 3);
    unref(timer);
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }

  private untilSilent(): string {
    return new Date(this.now().getTime() + SILENT_MS).toISOString();
  }

  private withAction(terminal: StoredTerminal, tab: string, action: AnswerAction): Pick<StoredTerminal, "answers"> {
    const at = this.now().toISOString();
    return { answers: terminal.answers.map((answer) => answer.tab === tab ? { ...answer, action: { ...action, at } } : answer) };
  }

  /** Look at a terminal again after a while. The earliest time that was asked for stands. */
  private later(id: string, ms: number): void {
    const at = Date.now() + ms;
    const waiting = this.timers.get(id);
    if (this.isOver || (waiting && waiting.at <= at)) return;
    clearTimeout(waiting?.timer);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.deliver(id);
    }, ms);
    // Nobody waits for the rest, so it doesn't keep the process.
    if (!this.listening.has(id)) unref(timer);
    this.timers.set(id, { at, timer });
  }

  private failed(error: unknown, doing: string): void {
    if (this.config.failed) this.config.failed(error, doing);
    else console.error(`Failed while ${doing}:`, error);
  }
}
