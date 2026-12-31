// ─────────────────────────────────────────────────────────────────────────────
// Delegated turns — a voice model that only talks, and an agent that thinks.
//
// GPT-Live with `delegation: "client"` calls no tools. It hands a request over
// and goes on talking, and all it says about the request is an id. What was
// asked is in the conversation, so that is where it is read: whole utterances
// are saved to the agent's store as they are said, and each request handed
// over runs one ordinary turn of the agent's loop on that conversation, with
// its own model, tools, permissions, memory and subscribers. The reply goes
// back under the id, and the voice model tells it in its own words.
//
// Two things need care:
//
//   - ORDER. A turn reads the store at every step, and what is said meanwhile
//     would land between a tool call and its result. So saves wait while a
//     turn runs, and land before the next one starts.
//   - WHAT WAS BEGUN IS FINISHED. An interruption stops the talking, not the
//     work, and so does hanging up: a cancelled turn may already have booked
//     something. Requests are taken one at a time, and those that came in
//     meanwhile share the next turn, which has read all of them.
// ─────────────────────────────────────────────────────────────────────────────

import {
  AbortError,
  isTurnSuspended,
  replyText,
  type IGloveRunnable,
  type Message,
  type SubscriberAdapter,
  type ToolResult,
  type ToolResultData,
} from "glove-core";
import type { S2SAdapter } from "./types";

/** What the agent's model is asked with each request that is handed over. */
export const DELEGATED_REQUEST =
  "The caller is on a live voice call, and a voice model speaks for you. It has handed their latest request over to you: work it out and carry it out. " +
  "The conversation above was transcribed from speech, so it can hold mistakes, unfinished phrases and later corrections: go by the latest. " +
  "If a detail you need is missing or unclear, ask for it instead of guessing. " +
  "Your reply isn't shown. The voice model tells the caller what it says, in its own words, so reply in a few plain sentences without markdown: what you found out or did, where it stands, and what comes next. " +
  "Say that something is done only once a tool has confirmed it.";

const TAKEN_TOGETHER = "This was taken up together with a later request, which gets the answer to all of it.";
const NO_REPLY = "The backend finished without an answer. Say that you have none yet, and offer to try again.";
const FAILED =
  "Something went wrong in the backend, so this may not have been done, or only in part. Tell the caller, and offer to check on it or try again.";
const NEEDS_APPROVAL = "This needs somebody's approval, which can't be given on this call, so it hasn't been done. Tell the caller.";

/** Tools that a delegated turn must not offer, by the signal the turn runs under. */
const hiddenTools = new WeakMap<AbortSignal, ReadonlySet<string>>();

/** What `signal`'s turn keeps from its model. Empty for a turn no call has started. */
export function toolsHiddenFrom(signal: AbortSignal | undefined): ReadonlySet<string> | undefined {
  return signal && hiddenTools.get(signal);
}

/** Saves messages in the order they come, and holds them back while a turn runs. */
export class ConversationSaves {
  private last: Promise<void> = Promise.resolve();
  private open: (() => void) | undefined;
  /** Why something the caller said is missing from the conversation. */
  private lost: { cause: unknown } | undefined;

  constructor(private readonly agent: IGloveRunnable) {}

  save(messages: Message[]): Promise<void> {
    const saved = this.last.then(() => this.agent.store.appendMessages(messages));
    this.last = saved.catch((cause) => {
      if (messages.some((message) => message.sender === "user" && !message.framework_context)) this.lost = { cause };
    });
    return saved;
  }

  /** Whether something the caller said could not be saved since this was last asked. */
  takeLost(): { cause: unknown } | undefined {
    const { lost } = this;
    this.lost = undefined;
    return lost;
  }

  /** Hold what comes from now on. Resolves once everything before it is saved. */
  hold(): Promise<void> {
    const before = this.last;
    const gate = new Promise<void>((resolve) => { this.open = resolve; });
    this.last = before.then(() => gate);
    return before;
  }

  /** Save what was held. */
  release(): Promise<void> {
    this.open?.();
    this.open = undefined;
    return this.settled();
  }

  settled(): Promise<void> {
    return this.last;
  }
}

/** What the turns need from the call they are for. */
export interface DelegatingCall {
  readonly agent: IGloveRunnable;
  readonly adapter: S2SAdapter;
  readonly saves: ConversationSaves;
  /** Tools the agent's model doesn't get on a call. */
  readonly excluded: ReadonlySet<string>;
  readonly prompt: string;
  /** The session that is open now, if one is. */
  session(): number | undefined;
  /** Resolves when the caller's last words have arrived and are on their way to the store. */
  callerFinished(): Promise<void>;
  /** Resolves when the voice model has told what it was just given. Rejects if it was cut off. */
  replyTold(): Promise<void>;
  /** Runs before an answer is given: what the turn changed should be known by then. */
  refresh(): Promise<void>;
  /** Tools that ran once the reply had been told. */
  afterReply(results: ToolResult[]): void;
  started(ids: string[]): void;
  finished(outcome: Outcome): void;
  toolStarted(name: string, input: unknown): void;
  toolFinished(name: string, result: ToolResultData): void;
  failed(error: Error): void;
}

/** How a turn on the requests `ids` ended: the reply it gave, or what went wrong. */
export interface Outcome {
  ids: string[];
  reply?: string;
  error?: Error;
}

interface Request {
  readonly id: string;
  /** The session it was handed over in: its id means nothing to another. */
  readonly session: number | undefined;
}

interface Turn {
  readonly requests: Request[];
  readonly controller: AbortController;
  /** The reply has been given to the voice model. */
  told: boolean;
  /** Results of the tools that waited for the reply to be told. */
  late: ToolResult[];
  /** The calls its model has made: their uids, or the tool's name where the provider gave no id. */
  readonly calls: Set<string>;
}

/** Runs each request a voice model hands over as a turn of the agent's own loop. */
export class DelegatedTurns {
  private waiting: Request[] = [];
  private turn: Turn | undefined;
  private working = false;
  private work: Promise<void> = Promise.resolve();
  /** The turn the agent is running, whoever started it, and the signal it runs under. */
  private running: { readonly id: string; readonly signal: AbortSignal | undefined } | undefined;
  /** The turn that was last said to start, until it does. */
  private starting: string | undefined;
  private detachers: Array<() => void> | undefined;

  constructor(private readonly call: DelegatingCall) {}

  /** Follow the agent's turns, and the tool calls in them. */
  attach(): void {
    if (this.detachers) return;
    const { agent, excluded } = this.call;
    agent.addSubscriber(this.follower);
    this.detachers = [
      () => agent.removeSubscriber(this.follower),
      agent.addTurnPreparer((signal) => this.begin(signal)),
      agent.addDeferredToolGate?.((signal) => {
        if (this.turn && signal === this.turn.controller.signal) return this.tellBeforeDeferred(this.turn);
      }),
      // The model isn't offered these. One called all the same must not reach
      // the permission gate, which would wait for somebody who can't answer.
      // Calls the host makes meanwhile, for a button say, are its own.
      agent.addToolCallGuard?.(({ tool, call }) => {
        if (!excluded.has(tool.name) || !this.turn || !this.isRunning(this.turn)) return undefined;
        const { calls } = this.turn;
        return call.id !== undefined || calls.has(call.uid) || calls.has(tool.name)
          ? { message: `${tool.name} can't be used on a live call.` }
          : undefined;
      }),
    ].filter((detach): detach is () => void => detach !== undefined);
  }

  detach(): void {
    for (const detach of this.detachers ?? []) detach();
    this.detachers = undefined;
    this.running = undefined;
    void this.call.saves.release();
  }

  /** The voice model hands a request over. */
  take(id: string): void {
    this.waiting.push({ id, session: this.call.session() });
    if (!this.working) this.work = this.workThrough();
  }

  /** Resolves when nothing that was handed over is left to do. */
  async settled(): Promise<void> {
    while (this.working) await this.work;
  }

  /** Give up on what was handed over. What a running turn's tools have done stays done. */
  cancel(): void {
    this.waiting = [];
    this.turn?.controller.abort();
  }

  /** A turn that waits behind another, a text turn say, isn't running yet. */
  private isRunning(turn: Turn): boolean {
    return this.running?.signal === turn.controller.signal;
  }

  /**
   * A turn of the agent begins, whoever started it. From here on core reports
   * its end, which it doesn't for one that a subscriber has kept from starting.
   */
  private async begin(signal: AbortSignal | undefined): Promise<void> {
    const { saves } = this.call;
    const { starting } = this;
    // Prepared by a runtime that runs no turn.
    if (starting === undefined) return;
    this.starting = undefined;
    // One turn runs at a time: the last one is over, though nobody said so.
    if (this.running) await saves.release();
    this.running = { id: starting, signal };
    await saves.hold();
    if (!this.turn || !this.isRunning(this.turn)) return;
    const lost = saves.takeLost();
    // Without it the turn would work on the request before.
    if (lost) throw new Error("What the caller said could not be saved, so their request was not worked on", lost);
  }

  private async end(): Promise<void> {
    this.running = undefined;
    await this.call.saves.release();
  }

  private async workThrough(): Promise<void> {
    this.working = true;
    try {
      while (this.waiting.length) {
        // Somebody listening to the call may throw. The next request still counts.
        try {
          await this.call.callerFinished();
        } catch (cause) {
          this.call.failed(asError(cause));
        }
        const requests = this.waiting.splice(0);
        if (!requests.length) continue;
        try {
          this.call.finished(await this.run(requests));
        } catch (cause) {
          this.call.failed(asError(cause));
        }
      }
    } finally {
      this.working = false;
    }
  }

  /** One turn for every request that is waiting: they are all in the conversation it reads. */
  private async run(requests: Request[]): Promise<Outcome> {
    const { call } = this;
    const ids = requests.map((request) => request.id);
    const turn: Turn = { requests, controller: new AbortController(), told: false, late: [], calls: new Set() };
    const { signal } = turn.controller;
    hiddenTools.set(signal, call.excluded);
    this.turn = turn;
    try {
      call.started(ids);
      const result = await call.agent.processRequest(call.prompt, signal, { from: "host" });
      const reply = spokenText("messages" in result ? result.messages : [result]);
      await this.tell(turn, reply || NO_REPLY);
      if (turn.late.length && this.answerable(turn).length) call.afterReply(turn.late);
      return { ids, reply };
    } catch (cause) {
      const error = asError(cause);
      if (!signal.aborted) {
        call.failed(error);
        // Not the error itself: it is written for whoever runs the agent.
        await this.tell(turn, isTurnSuspended(cause) ? NEEDS_APPROVAL : FAILED);
      }
      return { ids, error };
    } finally {
      if (this.isRunning(turn)) await this.end();
      this.turn = undefined;
    }
  }

  /** The requests whose session is still the one that is open. */
  private answerable(turn: Turn): string[] {
    const session = this.call.session();
    return session === undefined ? [] : turn.requests.filter((request) => request.session === session).map((request) => request.id);
  }

  /** Give the voice model the turn's answer, once. */
  private async tell(turn: Turn, text: string): Promise<void> {
    if (turn.told) return;
    turn.told = true;
    if (!this.answerable(turn).length) return;
    await this.call.refresh();
    const ids = this.answerable(turn);
    const last = ids.pop();
    if (last === undefined) return;
    const { adapter } = this.call;
    try {
      for (const id of ids) adapter.answerDelegation?.(id, TAKEN_TOGETHER, { speak: false });
      adapter.answerDelegation?.(last, text);
    } catch (cause) {
      // The socket is closing. The answer is in the conversation.
      this.call.failed(asError(cause));
    }
  }

  /**
   * The turn has called `deferred` tools (one that hangs up, say), which run
   * once its reply has reached the caller. So the reply is given now, and the
   * turn waits for it to be told. Rejecting drops the calls.
   */
  private async tellBeforeDeferred(turn: Turn): Promise<void> {
    if (!this.answerable(turn).length) throw new AbortError();
    await this.tell(turn, (await this.savedReply()) || NO_REPLY);
    // The caller may have hung up by now, and then nobody was told.
    if (!this.answerable(turn).length) throw new AbortError();
    await this.call.replyTold();
  }

  /** The reply of the turn that is running. It is in the store by now, but not returned yet. */
  private async savedReply(): Promise<string> {
    const messages = await this.call.agent.store.getMessages();
    let from = messages.length;
    while (from > 0 && !messages[from - 1]!.tool_results?.length && messages[from - 1]!.framework_context !== "host") from--;
    return spokenText(messages.slice(from));
  }

  private readonly follower: SubscriberAdapter = {
    record: async (type, data) => {
      switch (type) {
        // Core waits for these two, inside its queue of turns: what was said
        // before a turn is saved before it reads, and what was said during it
        // is saved before the next. A turn that events started counts too. A
        // subagent's turns are reported here as well, in the middle of one.
        case "turn_start":
          this.starting = (data as { turn_id: string }).turn_id;
          if (!this.running) await this.call.saves.settled();
          return;
        case "turn_end":
          if (this.running?.id === (data as { turn_id: string }).turn_id) await this.end();
          return;
        case "tool_use": {
          const { id, uid, name, input } = data as { id?: string; uid?: string; name: string; input: unknown };
          if (this.turn && this.isRunning(this.turn)) this.turn.calls.add((id !== undefined && uid) || name);
          this.call.toolStarted(name, input);
          return;
        }
        case "tool_use_result": {
          const { deferred, ...result } = data as unknown as ToolResult & { deferred?: boolean };
          // Only acknowledged so far: it runs after the reply.
          if (deferred) return;
          if (this.turn?.told) this.turn.late.push(result);
          this.call.toolFinished(result.tool_name, result.result);
        }
      }
    },
  };
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

function spokenText(messages: ReadonlyArray<Message>): string {
  return messages
    .filter((message) => message.sender === "agent")
    .map((message) => replyText(message).trim())
    .filter(Boolean)
    .join("\n");
}
