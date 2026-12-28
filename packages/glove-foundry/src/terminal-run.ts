/**
 * Terminals inside a run. The run opens them, reads the ones its agent writes
 * in its replies, and makes the calls of their buttons with the agent's own
 * tools. It works on the stored terminals directly and says which ones it
 * changed. People answer long after it has ended, so telling the agent of
 * that is for the runtime, which starts a run for it or passes it to the one
 * that is going.
 */
import type { IGloveRunnable, ToolCallAuthority } from "glove-core";
import {
  answerNote, buttonCalls, createTerminals, equipAgent, type AgentTerminals, type StoredTerminal, type TerminalCaches, type TerminalSpeaker, type TerminalStore,
} from "glove-terminals";
import { isTerminalDelivery, type FoundryConversationDelivery, type FoundryTerminalDelivery } from "./delegation.js";
import { shownAs } from "./owners.js";
import type { AgentInstance, FoundryDataAdapter } from "./primitives.js";
import { terminalStoreOf, terminalsConfig, type FoundryTerminalsOptions, type TerminalPlace, type TerminalsApplication } from "./terminals.js";

/** @internal A run says which terminal it opened or changed. */
export const FOUNDRY_TERMINAL_CHANGED_EVENT = "foundry.terminal.changed";

export interface FoundryTerminalChanged {
  readonly id: string;
  readonly agentId: string;
  readonly revision: number;
}

export interface RunTerminalsOptions {
  readonly application: TerminalsApplication;
  readonly data: FoundryDataAdapter;
  readonly agent: AgentInstance;
  readonly place: TerminalPlace;
  /** What the definition asks for. Undefined when the agent has no terminals now, and only hears of ones it had. */
  readonly options?: FoundryTerminalsOptions;
  readonly caches?: TerminalCaches;
  /** Which of the tools this run isn't given. */
  readonly withhold: (tool: string) => boolean;
  /** What the agent says is spoken, so nothing it writes is read. */
  readonly spoken: boolean;
  /** Whom the agent is acting for right now. */
  readonly authority: () => ToolCallAuthority;
  /** Somebody the agent doesn't work for has had a part in this run. No `speaker` can take that back. */
  readonly outsider: () => boolean;
  readonly emit: (event: { readonly type: string; readonly data?: unknown }) => void;
  /** Aborts when the run is cancelled. */
  readonly signal: AbortSignal;
}

export interface RunTerminals {
  readonly terminals: AgentTerminals;
  /**
   * What the agent is to be told of a delivery. The calls of buttons that wait
   * are made first, so it hears how they ended. Undefined when there is
   * nothing to tell.
   */
  told(delivery: FoundryTerminalDelivery): Promise<string | undefined>;
  stop(): void;
}

export async function mountRunTerminals(glove: IGloveRunnable, run: RunTerminalsOptions): Promise<RunTerminals> {
  const { application, agent, options, caches, emit, spoken, signal } = run;
  const config = terminalsConfig(application.terminals);
  const { link, savedTemplates, icons, pictures } = config;
  const buttons = buttonCalls(glove);
  const failed = (error: unknown, doing: string): void => {
    emit({ type: "foundry.terminal.failed", data: { doing, message: error instanceof Error ? error.message : String(error) } });
  };
  const terminals = createTerminals({
    ...config,
    // A document may ask for a secret when there is somewhere to keep it. People type theirs where the runtime is.
    ...(application.terminals.keepSecret ? { keepSecret: () => Promise.reject(new Error("Only the runtime takes what people type.")) } : {}),
    store: announced(terminalStoreOf(run.data), (terminal) => {
      emit({ type: FOUNDRY_TERMINAL_CHANGED_EVENT, data: { id: terminal.id, agentId: terminal.agent, revision: terminal.revision } satisfies FoundryTerminalChanged });
    }),
    agent: agent.id,
    meta: { ...run.place },
    shownAs: shownAs(application, agent),
    ...(options?.templates ? { templates: options.templates } : {}),
    ...(caches ? { caches } : {}),
    actions: buttons,
    changed: ({ id, revision, status }) => { void glove.notifySubscribers("terminal_changed", { id, revision, status }); },
    failed,
    signal,
  });

  // An agent that isn't given the tool to open one can't open one by writing it either.
  const opens = !run.withhold("glove_terminal_open");
  const takeBack = options ? await equipAgent(glove, {
    terminals, link, failed,
    inReplies: opens && (options.inReplies ?? !spoken),
    describe: opens && options.describe !== false,
    withhold: run.withhold,
    ...(options.scope === "conversation" ? { reaches: ({ meta }: StoredTerminal) => meta?.conversationId === run.place.conversationId } : {}),
    ...(savedTemplates ? { savedTemplates } : {}), ...(caches ? { caches } : {}),
    ...(icons ? { icons } : {}), ...(pictures ? { pictures } : {}),
    async speaker(call): Promise<TerminalSpeaker> {
      const authority = run.authority();
      const given = await options.speaker?.(call);
      return {
        ...(spoken ? { via: "voice" as const } : {}),
        ...(given ?? (authority.kind === "person" && authority.id ? { id: authority.id } : {})),
        // Unless the application knows better, only a person who began this is who the agent works for.
        outside: run.outsider() || (given ? given.outside : authority.kind !== "person" || authority.outside === true),
      };
    },
  }) : () => {};

  return {
    terminals,
    async told({ terminalId, about, note }) {
      if (about === "raised") return note;
      const terminal = await terminals.makeCalls(terminalId);
      if (about === "call") return undefined;
      return terminal ? answerNote(terminal) : note;
    },
    stop() {
      takeBack();
      buttons.remove();
      terminals.stop();
    },
  };
}

/** What people did on a terminal, for a handler that hears of it inside a run. */
export interface FoundryTerminalTold extends Pick<FoundryTerminalDelivery, "terminalId" | "note" | "by"> {
  /** `answered`: it has its answer. `raised`: they did something that isn't an answer. */
  readonly about: "answered" | "raised";
  /** Somebody other than the person the agent works for had a part in it, so it is information and no permission. */
  readonly outside: boolean;
}

/** @internal */
export type TerminalToldHandler = (told: ReadonlyArray<FoundryTerminalTold>) => void | Promise<void>;

type Delivery = FoundryConversationDelivery;

/**
 * What reaches a run of its agent's terminals. A button's call is made here,
 * and only then does the turn hear of the answer. The turn goes on meanwhile,
 * so a call that takes long holds nothing up.
 */
export class TerminalInbox {
  private readonly ready = new WeakSet<Delivery>();
  /** The ones that got here. One that is handed over again for safety can cross with the run it was meant for. */
  private readonly taken = new Set<string>();
  private readonly handlers = new Set<TerminalToldHandler>();
  private readonly work = new Set<Promise<void>>();

  constructor(private readonly run: {
    /** Undefined when the application has no terminals any more. */
    readonly terminals: RunTerminals | undefined;
    /** Let the turn read it. */
    readonly forward: (delivery: Delivery) => Promise<void>;
    /** Take back what the turn hasn't read yet. */
    readonly reclaim: (match: (delivery: Delivery) => boolean) => Promise<Delivery[]>;
    /** The run is about to act on it. */
    readonly joined: (delivery: Delivery) => void;
    readonly consumed: (deliveries: ReadonlyArray<Delivery>) => void;
    /** It couldn't be worked out now, and has to come again. */
    readonly failed: (delivery: Delivery, cause: unknown) => void;
  }) {}

  /** Whether a delivery has to go through here before the turn may read it. */
  takes(delivery: Delivery): boolean {
    return isTerminalDelivery(delivery) && !this.ready.has(delivery);
  }

  /** The deliveries a run starts with, once their calls are made. Those that leave nothing to tell are gone. */
  async first(deliveries: ReadonlyArray<Delivery>): Promise<Delivery[]> {
    const ready = await Promise.all(deliveries.filter((delivery) => this.isNew(delivery)).map((delivery) => this.takes(delivery) ? this.prepare(delivery) : delivery));
    return ready.flatMap((delivery) => delivery ?? []);
  }

  /** One that arrived while the run is going. */
  take(delivery: Delivery): void {
    if (this.isNew(delivery)) this.track(this.handle(delivery));
  }

  /** Hear of them in `handler` instead of the turn, those included that the turn hasn't read yet. */
  on(handler: TerminalToldHandler): () => Promise<void> {
    this.handlers.add(handler);
    const waiting = this.run.reclaim(isTerminalDelivery).then(async (unread) => {
      for (const delivery of unread) await this.handle(delivery);
    });
    this.track(waiting);
    return async () => {
      this.handlers.delete(handler);
      await waiting;
    };
  }

  /** Resolves when nothing is being worked on. */
  async settle(): Promise<void> {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  private isNew(delivery: Delivery): boolean {
    if (!isTerminalDelivery(delivery)) return true;
    if (this.taken.has(delivery.deliveryId)) return false;
    this.taken.add(delivery.deliveryId);
    return true;
  }

  private track(work: Promise<unknown>): void {
    const tracked: Promise<void> = work.then(() => {}, () => {}).finally(() => { this.work.delete(tracked); });
    this.work.add(tracked);
  }

  private async handle(delivery: Delivery): Promise<void> {
    const ready = this.takes(delivery) ? await this.prepare(delivery) : delivery;
    if (ready) await this.pass(ready);
  }

  private async prepare(delivery: Delivery): Promise<Delivery | undefined> {
    if (!isTerminalDelivery(delivery)) return delivery;
    try {
      const { terminals } = this.run;
      const note = terminals ? await terminals.told(delivery) : delivery.about === "call" ? undefined : delivery.note;
      if (note === undefined) {
        this.run.consumed([delivery]);
        return undefined;
      }
      const ready = { ...delivery, note };
      this.ready.add(ready);
      return ready;
    } catch (cause) {
      this.run.failed(delivery, cause);
      return undefined;
    }
  }

  private async pass(delivery: Delivery): Promise<void> {
    if (!isTerminalDelivery(delivery) || !this.handlers.size) return this.run.forward(delivery);
    const { terminalId, about, note, by, outside = false } = delivery;
    this.run.joined(delivery);
    try {
      for (const handler of [...this.handlers]) await handler([{ terminalId, about: about === "raised" ? about : "answered", note, ...(by ? { by } : {}), outside }]);
      this.run.consumed([delivery]);
    } catch (cause) {
      this.run.failed(delivery, cause);
    }
  }
}

/** A store that says what it stored. */
function announced(store: TerminalStore, stored: (terminal: StoredTerminal) => void): TerminalStore {
  return {
    ...store,
    async create(terminal) {
      const created = await store.create(terminal);
      if (created) stored(terminal);
      return created;
    },
    async replace(terminal, revision) {
      const replaced = await store.replace(terminal, revision);
      if (replaced) stored(terminal);
      return replaced;
    },
  };
}
