import type { Task, InboxItem, ContentPart, SubscriberAdapter, StoreAdapter, ModelAdapter, ToolCallContext, ToolCallIdAdapter, ToolCallSeed, ToolResultData, ToolSelectionContext } from "glove-core/core";
import type { Slot } from "glove-core/display-manager";
import type { IGloveRunnable, ToolInclude } from "glove-core/glove";
import type z from "zod";
import type { ReactNode } from "react";

export type { Task, InboxItem, ContentPart, Slot, SubscriberAdapter, StoreAdapter, ModelAdapter, ToolCallContext, ToolCallIdAdapter, ToolCallSeed, ToolResultData, ToolSelectionContext, IGloveRunnable };

// ─── Timeline ────────────────────────────────────────────────────────────────

export type TimelineEntry =
  | { kind: "user"; text: string; images?: string[] }
  | { kind: "agent_text"; text: string }
  | {
      kind: "tool";
      /** The provider's id for the call. Some providers reuse theirs from turn to turn. */
      id: string;
      /** Glove's id for the call, unique in the conversation. Absent for history stored before calls had one. */
      uid?: string;
      name: string;
      input: unknown;
      status: "running" | "success" | "error" | "aborted";
      output?: string;
      renderData?: unknown;
    }
  | {
      /**
       * A terminal (glove-terminals): a small screen to look at, fill in and
       * answer. It stands where the agent wrote it in its reply, or after the
       * call that opened it.
       */
      kind: "terminal";
      /**
       * What can be drawn while the agent still writes it. Nothing on it can be
       * pressed. It stays once the terminal is open, to show until that is read.
       */
      draft?: unknown;
      /** Set once it is open. */
      id?: string;
      url?: string;
    };

export type ToolEntry = Extract<TimelineEntry, { kind: "tool" }>;
export type TerminalEntry = Extract<TimelineEntry, { kind: "terminal" }>;

// ─── Agent state ─────────────────────────────────────────────────────────────

export interface GloveStats {
  turns: number;
  tokens_in: number;
  tokens_out: number;
  /** Cumulative prompt-cache write tokens (for billing / cost attribution). */
  cache_creation_input_tokens: number;
  /** Cumulative prompt-cache read tokens (billed at the reduced cache-read rate). */
  cache_read_input_tokens: number;
}

export interface GloveState {
  busy: boolean;
  isCompacting: boolean;
  timeline: TimelineEntry[];
  streamingText: string;
  tasks: Task[];
  inbox: InboxItem[];
  slots: EnhancedSlot[];
  stats: GloveStats;
}

// ─── Slot rendering ──────────────────────────────────────────────────────────

export interface SlotRenderProps<T = any> {
  data: T;
  resolve: (value: unknown) => void;
  reject: (reason?: string) => void;
}

export interface ToolResultRenderProps<T = any> {
  data: T;
  output?: string;
  status: "success" | "error" | "aborted";
}

// ─── Enhanced slots ──────────────────────────────────────────────────────────

export type SlotDisplayStrategy = "stay" | "hide-on-complete" | "hide-on-new";

export interface EnhancedSlot extends Slot<unknown> {
  toolName: string;
  toolCallId: string;
  createdAt: number;
  displayStrategy: SlotDisplayStrategy;
  status: "pending" | "resolved" | "rejected";
}

// ─── Render types ────────────────────────────────────────────────────────────

export type RenderStrategy = "interleaved" | "slots-before" | "slots-after" | "slots-only";

export interface MessageRenderProps {
  entry: Extract<TimelineEntry, { kind: "user" | "agent_text" }>;
  index: number;
  isLast: boolean;
}

export interface ToolStatusRenderProps {
  entry: ToolEntry;
  index: number;
  hasSlot: boolean;
}

export interface TerminalRenderProps {
  entry: TerminalEntry;
  index: number;
}

export interface StreamingRenderProps {
  text: string;
}

export interface InputRenderProps {
  send: (text: string, images?: { data: string; media_type: string }[]) => void;
  busy: boolean;
  abort: () => void;
}

export interface SlotContainerRenderProps {
  slots: EnhancedSlot[];
  renderSlot: (slot: EnhancedSlot) => ReactNode;
}

export interface GloveHandle {
  timeline: TimelineEntry[];
  streamingText: string;
  busy: boolean;
  slots: EnhancedSlot[];
  sendMessage: (text: string, images?: { data: string; media_type: string }[]) => void;
  abort: () => void;
  renderSlot: (slot: EnhancedSlot) => ReactNode;
  renderToolResult: (entry: ToolEntry) => ReactNode;
  resolveSlot: (slotId: string, value: unknown) => void;
  rejectSlot: (slotId: string, reason?: string) => void;
}

// ─── Tool display adapter ────────────────────────────────────────────────────

/** Display adapter passed to `ToolConfig.do()`. When the tool has a colocated
 *  `render`, the `renderer` field is auto-filled by the framework — so you only
 *  need to pass `{ input }`. For tools without `render`, pass `renderer` explicitly. */
export interface ToolDisplay {
  pushAndWait: <I, O = unknown>(slot: { renderer?: string; input: I }) => Promise<O>;
  pushAndForget: <I>(slot: { renderer?: string; input: I }) => Promise<string>;
}

/** Typed display for `defineTool` — eliminates `renderer` and provides full
 *  type safety on the display/resolve schemas. */
export interface TypedDisplay<D, R = void> {
  pushAndWait: (input: D) => Promise<R>;
  pushAndForget: (input: D) => Promise<string>;
}

// ─── Tool config (structurally matches GloveFoldArgs from core) ──────────────

export interface ToolConfig<I = any> {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  /**
   * Gate the tool behind a permission check.
   *
   * - `boolean` — applies to every invocation.
   * - `(input, call) => boolean | Promise<boolean>` — called with the
   *   model-supplied input on every call and awaited; resolve `true` to
   *   require a check for this call, `false` to skip it (e.g. read-only
   *   commands). `call` identifies the call being checked.
   */
  requiresPermission?: boolean | ((input: I, call?: ToolCallContext) => boolean | Promise<boolean>);
  /**
   * Whether an answer also holds for the same call made again (default). With
   * `false` each call is asked about, however often it is made.
   */
  rememberPermission?: boolean;
  unAbortable?: boolean;
  /**
   * Run `do` when the turn ends instead of when the model calls the tool:
   * for actions that must come after the reply, such as ending a call. The
   * model is told the call is queued; an aborted or failed turn drops it.
   */
  deferred?: boolean;
  /**
   * Decide, before each model request, whether this tool is offered. Called
   * with the tool's definition and `{ messages, tools, signal }`; absent
   * means always. A tool left out is refused if the model calls it anyway.
   */
  include?: ToolInclude;
  displayStrategy?: SlotDisplayStrategy;
  /**
   * The same arguments a tool folded into Glove gets. `call` says which call
   * this is: `{ uid, id?, name }`. `uid` is Glove's id for the call, the same
   * on its timeline entry (`ToolEntry.uid`), its stored result and its
   * permission request.
   */
  do: (
    input: I,
    display: ToolDisplay,
    glove?: IGloveRunnable,
    signal?: AbortSignal,
    selection?: ToolSelectionContext,
    call?: ToolCallContext,
  ) => Promise<ToolResultData>;
  /** Colocated renderer for this tool's display slots. When present, the tool
   *  name is auto-used as the slot renderer key — no need to pass `renderer`
   *  in `display.pushAndWait()` / `display.pushAndForget()`. */
  render?: (props: SlotRenderProps) => ReactNode;
  /** Secondary renderer for showing tool results from history (e.g. after reload).
   *  Receives the `renderData` from the tool result — use this to show a read-only
   *  view of what the user submitted via pushAndWait. */
  renderResult?: (props: ToolResultRenderProps) => ReactNode;
}

// ─── Compaction config (structurally matches CompactionConfig from core) ─────

export interface CompactionConfig {
  max_turns?: number;
  compaction_instructions: string;
  compaction_context_limit?: number;
}
