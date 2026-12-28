// What an application gives the terminals of an agent to work with.

import type { CacheNames } from "./check";
import type { DataFields, TerminalProblem } from "./document";
import type { DescribeAction } from "./present";
import type { TerminalStore } from "./store";
import type { TemplateStore, TerminalTemplate } from "./template";
import type { ActionCall, RecordedAnswer, StoredTerminal, TerminalAnswer, TerminalPerson, TerminalRaised } from "./terminal";

/** The caches of the agent. What `createCaches` of `glove-caches` returns is one. */
export interface TerminalCaches {
  definition(cache: string): Promise<CacheNames | undefined>;
  query(input: { cache: string; query: string; args?: DataFields; limit?: number }): Promise<
    | { readonly ok: true; readonly rows: ReadonlyArray<Readonly<DataFields>>; readonly truncated?: boolean }
    | { readonly ok: false; readonly problems: ReadonlyArray<{ readonly at: string; readonly problem: string }> }
  >;
  write(
    input: { cache: string; key: string; write: ReadonlyArray<DataFields> },
    /** `outside` when somebody other than the person the agent works for did it. */
    context: { cause: { kind: string; terminal: string; outside?: true }; chain: ReadonlyArray<string> },
  ): Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: "condition" | "invalid"; readonly problems: ReadonlyArray<{ readonly at: string; readonly problem: string }> }
  >;
  /** What could never work about a write that still has holes in it, with the design as it is or with this one. */
  check?(input: { cache: string; write: unknown; definition?: CacheNames }): Promise<ReadonlyArray<{ readonly at: string; readonly problem: string }>>;
  watch(listener: (event: { readonly cache: string }) => void): () => void;
}

/** How the tool call of a button is made. */
export interface TerminalActions {
  /** Whether the agent has this tool. */
  readonly has: (tool: string) => boolean;
  /** Whether the tool can be used as this account. */
  readonly hasAccount?: (tool: string, account: string) => boolean;
  /**
   * Make the call, checked as if the agent had made it, for the person who
   * pressed. It is asked once and never again, whatever comes of it. `signal`
   * is the one of the configuration: once it has aborted, a call that isn't
   * `ok` counts as one nobody knows the end of. Left out when another process
   * makes these calls, with `makeCalls`.
   */
  readonly run?: (call: ActionCall, context: { readonly terminal: StoredTerminal; readonly answer: TerminalAnswer; readonly signal?: AbortSignal }) => Promise<ActionResult>;
  /**
   * Without `run`: a call waits on a terminal that still has other tabs to
   * answer, so nothing else says so to the process that makes them. Asked
   * again as long as the call waits, so twice has to be the same as once.
   */
  readonly handOver?: (terminal: StoredTerminal) => Promise<void>;
}

export interface ActionResult {
  readonly ok: boolean;
  /** What came of it, or why it failed. */
  readonly note?: string;
}

export interface StoredFile {
  readonly name?: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** Where files that people give are kept, and where the ones an agent shows come from. */
export interface TerminalFiles {
  /** Keep a file, and return the id it can be read by. */
  keep(file: StoredFile, terminal: StoredTerminal): Promise<string>;
  read(id: string, terminal: StoredTerminal): Promise<StoredFile | null>;
}

/** Named icons, from whichever set the application draws. */
export interface TerminalIcons {
  has(name: string): boolean;
  find(query: string): ReadonlyArray<string> | Promise<ReadonlyArray<string>>;
}

/** A secret that somebody typed: where, and who it was. */
export interface TypedSecret {
  readonly terminal: StoredTerminal;
  /** The id of the input. */
  readonly input: string;
  readonly by: TerminalPerson;
  /** The same when the same value is given again after a failure. */
  readonly key: string;
}

export interface TerminalsConfig {
  readonly store: TerminalStore;
  /** Whose terminals these are. No other agent's can be seen or changed here. */
  readonly agent: string;
  /** Stored with every terminal opened here, such as the conversation it belongs to. */
  readonly meta?: DataFields;
  /** The address of a terminal. */
  readonly link: (terminal: StoredTerminal) => string;
  /** Who a client says is asking. */
  readonly shownAs?: { readonly name?: string; readonly works_for?: string };
  readonly templates?: ReadonlyArray<TerminalTemplate>;
  /** Where templates the agent saves are kept. Without it the agent can't save any. */
  readonly savedTemplates?: TemplateStore;
  readonly caches?: TerminalCaches;
  /** Keep a secret and return a reference to it. Without it, a document that asks for one is refused. */
  readonly keepSecret?: (value: string, about: TypedSecret) => Promise<string>;
  readonly actions?: TerminalActions;
  readonly files?: TerminalFiles;
  readonly icons?: TerminalIcons;
  /**
   * Sites pictures may come from, such as `images.example.com` (its subdomains
   * count too), or a function that decides. An address can carry words out to
   * whoever runs the site, so without this no picture is shown.
   */
  readonly pictures?: ReadonlyArray<string> | ((url: URL) => boolean);
  /** Backgrounds of the application's own, such as `acme:floor-plan`. */
  readonly backgrounds?: ReadonlyArray<string>;
  /** The application's own sentence for what an action will do. */
  readonly describeAction?: DescribeAction;
  /**
   * Tell the agent that a terminal has its answer. Resolves when the agent has
   * been told, and is asked again later when it rejects. Leave it out in a
   * process that doesn't do this: the answer then waits for one that does.
   */
  readonly wake?: (terminal: StoredTerminal, note: string) => Promise<void>;
  /** Whether the agent has been told already, asked when the process that was telling it stopped. */
  readonly wasWoken?: (terminal: StoredTerminal) => Promise<boolean>;
  /** Tell the agent what people did that isn't an answer. `id` is the same when it is told again after a failure. Left out like `wake`. */
  readonly tell?: (terminal: StoredTerminal, told: { readonly id: string; readonly note: string; readonly raised: ReadonlyArray<TerminalRaised> }) => Promise<void>;
  /** An answer was recorded, with the line it leaves in the chat. A quiet button leaves none. */
  readonly answered?: (answered: { readonly terminal: StoredTerminal; readonly answer: RecordedAnswer; readonly line?: string }) => void | Promise<void>;
  /** A terminal this process opened or changed looks different now. */
  readonly changed?: (terminal: StoredTerminal) => void;
  /** Told of work that failed in the background. Printed when left out. */
  readonly failed?: (error: unknown, doing: string) => void;
  /**
   * Aborts when the work this is for is stopped, such as one run of an agent.
   * The call that is being made hears of it, and none begins after that. Those
   * that wait are left for another process.
   */
  readonly signal?: AbortSignal;
  /** The most a document may hold, in bytes. Never less than 256 KiB. */
  readonly maxBytes?: number;
  readonly now?: () => Date;
}

/** What came of opening or changing a terminal. */
export type TerminalOpened =
  | { readonly ok: true; readonly terminal: StoredTerminal; readonly url: string; readonly leftOut: ReadonlyArray<TerminalProblem> }
  | { readonly ok: false; readonly problems: ReadonlyArray<TerminalProblem>; readonly leftOut: ReadonlyArray<TerminalProblem> };
