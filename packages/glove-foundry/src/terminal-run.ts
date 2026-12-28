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
import type { FoundryCause } from "./chain.js";
import type { FoundryTerminalDelivery } from "./delegation.js";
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
    prime: opens && options.prime !== false,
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

/** @internal */
export function terminalTold({ terminalId, about, note, by, outside }: FoundryTerminalDelivery & FoundryCause): FoundryTerminalTold {
  return { terminalId, about: about === "raised" ? about : "answered", note, ...(by ? { by } : {}), outside: outside === true };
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
