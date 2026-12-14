/**
 * Extensions: how the parts of Lether that are not the core loop plug in.
 *
 * An extension adds tools (behind the gateway like every other tool), text
 * for the per-call context block, instructions for the system prompt, kinds
 * of child thread, a conversation store, or anything else Glove's builder
 * allows. The core knows nothing about what a given extension is for.
 */
import type { IGloveBuilder, StoreAdapter } from "glove-core";
import type { LetherTool } from "./gateway.js";
import type { Session } from "./session.js";
import type { CallKind } from "./permissions.js";
import type { BriefContribution } from "./threads/brief.js";
import type { LetherThread } from "./threads.js";

/** A kind of thread a parent can start. */
export interface AgentKind {
  description: string;
  /**
   * Tool names it gets. Absent means every tool its parent has. The list is
   * exact for Lether's own tools; a read-only tool an extension adds is
   * always kept, so it reaches explorers and verifiers without being listed.
   */
  tools?: ReadonlyArray<string>;
  /** The mode it runs in when the parent's is wider. */
  mode?: "plan" | "default" | "accept-edits" | "auto";
  /** Added to its system prompt. */
  prompt: string;
  /** The model it runs on unless the caller names one: a key of the `models` option. */
  model?: string;
  /** Where threads of this kind work when the caller names nothing: the parent's checkout (shared, the default) or a git worktree of their own. */
  isolation?: "shared" | "worktree";
}

/** What a thread's turn came to, as `Lether.run` returns it. */
export interface TurnResult {
  text: string;
  report: string;
  complete: boolean;
  rounds: number;
  problems: string[];
  /** Questions the turn ended on, waiting for the user. Such a turn is not sent back by the gate. */
  questions?: string[];
  /** Set when a budget (tokens or wall time) ended the turn: what ran out. */
  stopped?: string;
  /**
   * Set when the model's last reply was cut off at its output limit and still was after the
   * retries Lether allows: why it counts as cut off (the stop reason the adapter gave). Such a
   * turn is not complete.
   */
  cutOff?: string;
  /**
   * Checks the host ran itself in this turn, to complete a task or to pass
   * the completion gate, instead of sending the model back for them.
   */
  hostChecks?: number;
}

export interface LetherExtension {
  /** Unique among the extensions of one Lether; used in error messages. */
  name: string;
  /** Once, before the first thread is built: register hooks, warm caches, read settings. */
  setup?: (session: Session) => void | Promise<void>;
  /** Tools for one thread. They run behind the gateway. A name already taken is an error. */
  tools?: (session: Session, thread: LetherThread) => LetherTool<any>[] | Promise<LetherTool<any>[]>;
  /**
   * Text appended to the block shown before every model call, after
   * `<location>` and `<tasks>`. Keep it short and return undefined when
   * there is nothing to say: it is read on every step.
   */
  context?: (session: Session, thread: LetherThread) => string | undefined | Promise<string | undefined>;
  /** Text added to a thread's system prompt. Read once, when the thread is built. */
  instructions?: (session: Session, thread: LetherThread) => string | undefined | Promise<string | undefined>;
  /** Kinds of child thread, by name. */
  agents?: Record<string, AgentKind> | ((session: Session) => Record<string, AgentKind> | Promise<Record<string, AgentKind>>);
  /**
   * Raw access to a thread's Glove builder before it is built: MCP servers,
   * skills, extra context providers with their own delivery. Tools folded
   * here are put behind the gateway after the build.
   */
  mount?: (builder: IGloveBuilder, thread: LetherThread, session: Session) => void | Promise<void>;
  /**
   * The call kind of a tool this extension folds in `mount`. The first
   * extension to answer wins; a tool nobody classifies is `other`, which
   * plan mode neither offers nor allows.
   */
  kindOf?: (tool: string) => CallKind | undefined;
  /**
   * Text added to a new child thread's brief, after the parent's goal:
   * bounded, and nothing when it has nothing to add. A hook that fails adds
   * nothing.
   */
  brief?: BriefContribution["brief"];
  /** The conversation store for a thread. The first extension to return one wins. */
  store?: (thread: LetherThread, session: Session) => StoreAdapter | undefined | Promise<StoreAdapter | undefined>;
  /**
   * A number that changes when the tools this extension offers have changed (an MCP server
   * announced a new tool list, say). Before each turn, a thread whose agent was built with
   * another number has its tools from this extension asked for again and replaced.
   */
  toolsVersion?: () => number;
  /** Before each turn of a thread, once its agent is built and before the first model call. */
  beforeTurn?: (session: Session, thread: LetherThread) => void | Promise<void>;
  /** After each turn of a thread, gate rounds included. The place to save session state. */
  afterTurn?: (session: Session, thread: LetherThread, result: TurnResult) => void | Promise<void>;
  /**
   * When a turn ends by throwing (a model error, an abort) instead of with a
   * result. `afterTurn` is not called for it. Errors thrown here are ignored:
   * the turn's own error is the one the caller sees.
   */
  turnFailed?: (session: Session, thread: LetherThread, error: unknown) => void | Promise<void>;
  /** When the Lether is disposed. */
  dispose?: (session: Session) => void | Promise<void>;
}
