// ─────────────────────────────────────────────────────────────────────────────
// RealtimeAgent — running a Glove agent on a speech-to-speech model.
//
// WHY THIS IS A WRAPPER AND NOT A ModelAdapter.
//
// Every other model in glove-core is a function: messages in, messages out,
// and Glove owns the loop — it decides when to call a tool, when to retry,
// when the turn is over. A realtime model cannot be plugged in there, because
// it owns that loop itself. It listens continuously, decides on its own when
// the user stopped talking, emits tool calls mid-utterance, and keeps the
// conversation state on the provider's side. Dressing that up as a
// `ModelAdapter` would be a lie about who is driving, and the seams would
// show the first time a tool call arrived while Glove thought it was idle.
//
// So the loop stays with the provider and the AUTHORING stays with Glove. You
// declare tools, prompt, permissions and store exactly as you always do; this
// class reads that declaration, configures the session with it, and executes
// each tool call back through the same `Tool.run` the cascaded pipeline uses.
// One definition, two runtimes — which is the whole point, because the
// alternative is maintaining a parallel set of hand-written JSON schemas that
// drift from the real tools.
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter } from "eventemitter3";
import {
  deferredToolAcknowledgement,
  deferredToolResultsMessage,
  getToolJsonSchema,
  defaultToolCallIds,
  issueToolCallUid,
  type IGloveRunnable,
  type ModelAdapter,
  type Tool,
  type ToolCallContext,
  type ToolResult,
  type ToolResultData,
} from "glove-core";
import { createS2SAdapter, type CreateS2SAdapterArgs } from "./create-adapter";
import { S2SHost, type S2SHostOptions } from "./host";
import type { S2SAdapter, S2SEvents, S2SSessionConfig, S2STool, S2STranscriptFragment } from "./types";

/**
 * A `ModelAdapter` that CARRIES its S2S configuration, so the agent
 * definition is the single place realtime behaviour is declared.
 */
export interface S2SDrivenModel extends ModelAdapter {
  /** The realtime configuration — `RealtimeAgent` derives the provider
   *  session from this when no explicit `adapter` is passed. */
  s2s: CreateS2SAdapterArgs;
}

/**
 * The model slot for agents whose turns are driven by an S2S provider.
 *
 * A Glove needs a ModelAdapter to build, but a RealtimeAgent-driven agent
 * never runs Glove's own loop — the realtime model IS the model. Two forms:
 *
 * ```ts
 * // placeholder only — you construct/pass the adapter yourself
 * model: s2sDrivenModel("s2s-front")
 *
 * // carry the FULL realtime config on the agent definition — provider,
 * // model, voice, turn-taking, all typed — and RealtimeAgent derives the
 * // adapter from it: new RealtimeAgent({ agent }) with no `adapter`.
 * model: s2sDrivenModel({
 *   label: "s2s-front",
 *   provider: "openai",
 *   voice: "marin",
 *   turnDetection: { type: "semantic_vad", eagerness: "low" },
 * })
 * ```
 *
 * Either way it fails loudly (naming the agent) if anything ever runs
 * `processRequest`, and swapping in a real `createAdapter(...)` to serve
 * TEXT turns from the same agent definition stays a one-line change.
 */
export function s2sDrivenModel(label?: string): ModelAdapter;
export function s2sDrivenModel(config: CreateS2SAdapterArgs & { label?: string }): S2SDrivenModel;
export function s2sDrivenModel(
  arg: string | (CreateS2SAdapterArgs & { label?: string }) = "s2s-driven",
): ModelAdapter | S2SDrivenModel {
  const label = typeof arg === "string" ? arg : (arg.label ?? "s2s-driven");
  const base: ModelAdapter = {
    name: label,
    async prompt(): Promise<never> {
      throw new Error(
        `This agent's turns are driven by an S2S provider through RealtimeAgent — ` +
          `the "${label}" ModelAdapter is a placeholder. Wire a real adapter ` +
          `(createAdapter(...) from glove-core) to serve text turns from the same agent.`,
      );
    },
    setSystemPrompt() {
      /* the realtime session carries the prompt */
    },
  };
  if (typeof arg === "string") return base;
  const { label: _l, ...s2s } = arg;
  return { ...base, s2s };
}

/** Does this agent's model slot carry realtime configuration? */
export function isS2SDrivenModel(model: ModelAdapter): model is S2SDrivenModel {
  const s2s = (model as Partial<S2SDrivenModel>).s2s;
  return typeof s2s === "object" && s2s !== null;
}

export interface RealtimeAgentConfig {
  /** A built Glove. Its prompt and tools configure the session. */
  agent: IGloveRunnable;
  /**
   * The provider session. Optional when the agent was built with
   * `model: s2sDrivenModel({ provider, ... })` — the adapter is then derived
   * from the config carried on the agent's model slot. An explicit adapter
   * always wins.
   */
  adapter?: S2SAdapter;
  /** Provider-specific voice id. */
  voice?: string;
  /**
   * Override the instructions sent to the voice model. Defaults to the
   * agent's system prompt — but a prompt written for a text agent often wants
   * adjusting for speech (no markdown, shorter turns), and this is the seam
   * for that without forking the agent.
   */
  instructions?: string;
  /**
   * Tools to withhold from the voice model, by name.
   *
   * Not every tool belongs in a spoken conversation. A tool that renders UI,
   * or takes thirty seconds, is worse than useless mid-utterance: the model
   * calls it and the room goes silent. Withheld tools stay available to the
   * same agent's text turns.
   *
   * Two kinds of tool should almost always be listed here:
   * - Tools with `requiresPermission` — the voice path executes `Tool.run`
   *   directly, without the Executor, so there is no permission prompt. A
   *   gated tool called from a voice turn runs UNGATED.
   * - Tools that call `display.pushAndWait` — the voice path passes no
   *   `handOver`, so a blocking display call throws instead of rendering.
   */
  excludeTools?: string[];
  /** Notified when a tool call starts and finishes — for HUDs and metrics. */
  onToolCall?: (name: string, phase: "start" | "done" | "error", detail?: unknown) => void;
  /**
   * A `deferred` tool (one that ends the call, say) is acknowledged to the
   * model when called and runs once the model has finished speaking its
   * reply. This is how long to wait for that reply to start before running
   * the tool anyway, for a model that says nothing more. Default 5000 ms.
   */
  deferredToolReplyMs?: number;
  /**
   * Do for a continuous provider (GPT-Live) what it leaves to its host: tell
   * when the agent is speaking from the length of its audio, let it speak
   * again after an interruption, join transcript fragments into whole
   * utterances (`user_said`, `agent_said`), and send silence while the
   * microphone sends nothing, which Gemini Live needs too. Pass options to
   * tune it. See `S2SHost`.
   *
   * Off by default here, because a host may already report its real playback
   * with `notifyPlaybackState()` and `resumeOutput()`; doing both would tell
   * everything twice. `voiceCall` in glove-foundry turns it on.
   */
  host?: boolean | S2SHostOptions;
}

/** A call to a deferred tool, acknowledged and waiting for the reply to finish. */
interface QueuedCall {
  callId: string;
  /** Glove's id for the call, given to the tool when it runs. */
  uid: string;
  tool: Tool<unknown>;
  input: unknown;
}

export type RealtimeAgentEvents = {
  /** Continuous providers expose original fragments. Whole utterances (`user_said`, `agent_said`) come only with `host`. */
  transcript: [fragment: S2STranscriptFragment];
  usage: [usage: { seconds: number; final: boolean }];
  /** Final transcript of a user utterance. */
  user_said: [text: string];
  /** Final transcript of an agent utterance. */
  agent_said: [text: string];
  /** Streaming agent transcript, for live captions. */
  agent_delta: [text: string];
  tool_started: [name: string, input: unknown];
  tool_finished: [name: string, output: unknown];
  error: [Error];
};

export class RealtimeAgent extends EventEmitter<RealtimeAgentEvents> {
  private readonly agent: IGloveRunnable;
  /** The provider session, exposed so a transport-mode host can subscribe to
   *  `audio` / speech events without keeping a second reference around. */
  readonly adapter: S2SAdapter;
  private readonly excluded: Set<string>;
  private started = false;
  private stopping: Promise<void> | null = null;
  private sessionGeneration = 0;
  /** Listeners THIS class attached, so stop() removes only its own — a host's
   *  `audio` / `interrupted` listeners on the adapter must survive a stop. */
  private readonly bound: Array<[keyof S2SEvents, (...args: never[]) => void]> = [];
  private queued: QueuedCall[] = [];
  private agentSpeaking = false;
  /** A deferred tool was acknowledged and the reply to that hasn't started. */
  private awaitingReply = false;
  private replyTimer: ReturnType<typeof setTimeout> | undefined;
  /** A batch of queued calls is running. */
  private settlingQueued = false;
  private host: S2SHost | undefined;

  constructor(private readonly cfg: RealtimeAgentConfig) {
    super();
    this.agent = cfg.agent;
    if (cfg.adapter) {
      this.adapter = cfg.adapter;
    } else if (cfg.agent.model && isS2SDrivenModel(cfg.agent.model)) {
      this.adapter = createS2SAdapter(cfg.agent.model.s2s);
    } else {
      throw new Error(
        "RealtimeAgent needs a provider session: pass `adapter`, or build the agent with " +
          "model: s2sDrivenModel({ provider, ... }) so the adapter can be derived from it.",
      );
    }
    this.excluded = new Set(cfg.excludeTools ?? []);
  }

  get isConnected(): boolean {
    return this.adapter.isConnected;
  }

  /** The adapter's audio contract, so a host can wire capture correctly. */
  get mode(): "device" | "transport" {
    return this.adapter.mode;
  }

  /**
   * The tools this agent will expose to the voice model, as the provider sees
   * them. Exposed for assertion in tests and for HUDs — a voice agent silently
   * missing a tool is hard to notice from the outside.
   */
  get exposedTools(): S2STool[] {
    return this.agent.tools
      .filter((t) => !this.excluded.has(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: getToolJsonSchema(t),
      }));
  }

  async start(): Promise<void> {
    if (this.stopping) await this.stopping;
    if (this.started) return;
    this.started = true;
    ++this.sessionGeneration;

    this.listen("tool_call", (call) => void this.runTool(call));
    this.listen("transcript", (fragment) => this.emit("transcript", fragment));
    this.listen("usage", (usage) => this.emit("usage", usage));
    this.listen("user_transcript", (text, isFinal) => {
      if (isFinal && text) this.emit("user_said", text);
    });
    this.listen("agent_transcript_delta", (text) => this.emit("agent_delta", text));
    this.listen("agent_transcript_done", (text) => {
      if (text) this.emit("agent_said", text);
    });
    this.listen("error", (err) => this.emit("error", err));
    this.listen("agent_speech_started", () => {
      this.agentSpeaking = true;
      this.awaitingReply = false;
      clearTimeout(this.replyTimer);
    });
    this.listen("agent_speech_stopped", () => {
      this.agentSpeaking = false;
      if (!this.awaitingReply) void this.runQueued();
    });
    // Adapters report an interruption before the speech it stopped. Resuming
    // output flushes the host's queue in the same way, but nobody spoke.
    this.listen("interrupted", () => { if (!this.host?.isResuming) this.dropQueued(); });
    if (this.cfg.host) {
      this.host = new S2SHost(this.adapter, this.cfg.host === true ? {} : this.cfg.host);
      this.host.start();
    }

    const config: S2SSessionConfig = {
      instructions: this.cfg.instructions ?? this.agent.getSystemPrompt(),
      voice: this.cfg.voice,
      tools: this.exposedTools,
    };
    try {
      await this.adapter.connect(config);
      await this.refreshContext();
    } catch (error) {
      // A failed initial snapshot must not leave a half-started session.
      await this.stop().catch(() => {});
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.started = false;
    ++this.sessionGeneration;
    this.lastRuntimeContext = undefined;
    this.queued = [];
    this.agentSpeaking = false;
    this.awaitingReply = false;
    clearTimeout(this.replyTimer);
    // While the transcript listeners are still there to take the last words.
    this.host?.stop();
    this.host = undefined;
    // Keep final usage/error forwarding alive while a continuous session drains,
    // and the last words, which an adapter tells as it disconnects. Remove the
    // other listeners immediately so shutdown cannot start work.
    const draining = this.bound.splice(0);
    const last: ReadonlySet<keyof S2SEvents> = new Set(["usage", "error", "user_transcript", "agent_transcript_done"]);
    for (const [event, fn] of draining) {
      if (!last.has(event)) this.adapter.off(event, fn as never);
    }
    const completion = Promise.resolve().then(() => this.adapter.disconnect()).finally(() => {
      for (const [event, fn] of draining) this.adapter.off(event, fn as never);
      this.stopping = null;
    });
    this.stopping = completion;
    return completion;
  }

  private listen<E extends keyof S2SEvents>(
    event: E,
    fn: (...args: S2SEvents[E]) => void,
  ): void {
    this.adapter.on(event, fn as never);
    this.bound.push([event, fn as (...args: never[]) => void]);
  }

  /** Feed microphone PCM. `transport` mode only. */
  sendAudio(pcm: Int16Array): void {
    this.host?.heard(pcm);
    this.adapter.sendAudio(pcm);
  }

  /**
   * Push text into the live conversation.
   *
   * `respond: true` asks the model to say something about it — the path an
   * async result takes when it finally lands and the caller is owed an answer.
   * `respond: false` is silent context: a correction, an overheard line, a
   * fact that should inform the next reply without triggering one.
   *
   * `role: "system"` marks it as framework or product context rather than
   * something the caller said. Adapters whose provider has no system role for
   * mid-call text send it as user text marked `[system]`.
   */
  inject(text: string, opts?: { respond?: boolean; role?: "user" | "system" }): void {
    this.adapter.injectText(text, opts);
  }

  /** Re-send prompt and tools mid-call — after folding a new tool, say. */
  async refreshSession(): Promise<void> {
    this.adapter.updateSession({
      instructions: this.cfg.instructions ?? this.agent.getSystemPrompt(),
      tools: this.exposedTools,
    });
    await this.refreshContext();
  }

  private lastRuntimeContext: string | undefined;

  /** Refresh silent state without rewriting session instructions or triggering speech. */
  async refreshContext(): Promise<void> {
    if (!this.agent.getRuntimeContext) return;
    const generation = this.sessionGeneration;
    const messages = await this.agent.getRuntimeContext();
    if (generation !== this.sessionGeneration) return;
    const text = messages.map(message => message.text ?? "").filter(Boolean).join("\n\n");
    if (text === this.lastRuntimeContext) return;
    if (text || this.lastRuntimeContext) {
      this.adapter.injectText(`Current runtime context (supersedes earlier runtime snapshots):\n${text || "No active runtime context."}`, { respond: false });
    }
    this.lastRuntimeContext = text;
  }

  // ── tool execution ─────────────────────────────────────────────────────────

  /**
   * Run one tool call from the model.
   *
   * The failure path matters more than the happy path here. In a text agent a
   * thrown tool is a retry; in a voice call it is DEAD AIR, and the provider
   * will sit waiting for a result that never comes with the caller listening
   * to silence. So every branch — unknown tool, unparseable arguments, a
   * throw inside the tool — still returns a result to the model. It gets an
   * error it can speak ("I couldn't pull that up") instead of nothing.
   */
  private async runTool(call: { callId: string; name: string; arguments: string }): Promise<void> {
    const generation = this.sessionGeneration;
    const currentSession = () => this.started && generation === this.sessionGeneration;
    if (!currentSession()) return;
    const tool = this.agent.tools.find((t) => t.name === call.name) as Tool<unknown> | undefined;

    if (!tool || this.excluded.has(call.name)) {
      this.adapter.sendToolResult(call.callId, {
        status: "error",
        data: null,
        message: `Unknown tool: ${call.name}`,
      });
      return;
    }

    let input: unknown;
    try {
      input = call.arguments ? JSON.parse(call.arguments) : {};
    } catch {
      this.adapter.sendToolResult(call.callId, {
        status: "error",
        data: null,
        message: "Arguments were not valid JSON.",
      });
      return;
    }

    // Tools are told which call they run under, as in a text turn. The uid
    // comes from wherever the agent's do: its `toolCallIds`, its store, or
    // the default.
    let uid: string;
    try {
      uid = await issueToolCallUid(this.agent.toolCallIds ?? defaultToolCallIds, { tool_name: call.name, input_args: input, id: call.callId });
    } catch (error) {
      this.adapter.sendToolResult(call.callId, {
        status: "error",
        data: null,
        message: `The call could not be given an id: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    const context: ToolCallContext = { uid, id: call.callId, name: call.name };

    // The agent's own rules about its calls hold on a call as well. Like in a
    // text turn, they see the arguments as the model wrote them.
    const refused = await this.agent.guardToolCall?.({ tool, input, call: context });
    if (refused) {
      this.adapter.sendToolResult(call.callId, { status: "error", data: refused.data ?? null, message: refused.message });
      return;
    }

    // Validate against the tool's own schema when it has one, so a voice call
    // gets the same input guarantees as a text turn rather than a surprise
    // inside the implementation.
    if (tool.input_schema) {
      const parsed = tool.input_schema.safeParse(input);
      if (!parsed.success) {
        this.adapter.sendToolResult(call.callId, {
          status: "error",
          data: null,
          message: `Invalid arguments: ${parsed.error.message}`,
        });
        return;
      }
      input = parsed.data;
    }

    if (tool.deferred) {
      // Answered now so the model can finish what it is saying; run once it has.
      this.queued.push({ callId: call.callId, uid: context.uid, tool, input });
      this.awaitingReply = true;
      clearTimeout(this.replyTimer);
      this.replyTimer = setTimeout(() => {
        this.awaitingReply = false;
        if (!this.agentSpeaking) void this.runQueued();
      }, this.cfg.deferredToolReplyMs ?? 5_000);
      this.adapter.sendToolResult(call.callId, { status: "success", data: deferredToolAcknowledgement(tool.name) });
      return;
    }

    this.cfg.onToolCall?.(call.name, "start", input);
    this.emit("tool_started", call.name, input);

    try {
      const result = await tool.run(input, undefined, undefined, undefined, context);
      this.cfg.onToolCall?.(call.name, "done", result);
      this.emit("tool_finished", call.name, result);
      if (!currentSession()) return;
      // Same contract as the model adapters: `renderData` (and the summary
      // plumbing) is client-only and never reaches a model — tools rely on
      // that to keep sensitive UI data out of the provider.
      const { renderData: _rd, summary: _s, generateSummaryArgs: _gsa, ...wire } =
        result as ToolResultData;
      // Refresh before the result can trigger the next spoken turn. A context
      // read failure must not relabel an already successful tool as failed.
      try { await this.refreshContext(); }
      catch (error) { this.emit("error", error instanceof Error ? error : new Error(String(error))); }
      if (currentSession()) this.adapter.sendToolResult(call.callId, wire);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.cfg.onToolCall?.(call.name, "error", error);
      this.emit("error", error);
      if (currentSession()) this.adapter.sendToolResult(call.callId, {
        status: "error",
        data: null,
        message: error.message,
      });
    }
  }

  // ── deferred tools ─────────────────────────────────────────────────────────

  /** The reply is over: run the queued calls in order, then tell the model what they did. */
  private async runQueued(): Promise<void> {
    // One batch at a time, so a call queued while another runs waits its turn.
    if (this.settlingQueued || !this.queued.length) return;
    this.settlingQueued = true;
    const generation = this.sessionGeneration;
    const live = () => this.started && generation === this.sessionGeneration;
    const results: ToolResult[] = [];
    try {
      // A call leaves the queue only when it starts. An interruption or
      // stop() while one runs empties the queue, so the calls behind it are
      // dropped there and never start here.
      for (const queued of [...this.queued]) {
        const index = live() ? this.queued.indexOf(queued) : -1;
        if (index < 0) break;
        this.queued.splice(index, 1);
        const { callId, uid, tool, input } = queued;
        this.cfg.onToolCall?.(tool.name, "start", input);
        this.emit("tool_started", tool.name, input);
        let result: ToolResultData;
        try {
          result = await tool.run(input, undefined, undefined, undefined, { uid, id: callId, name: tool.name });
          this.cfg.onToolCall?.(tool.name, "done", result);
          this.emit("tool_finished", tool.name, result);
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          this.cfg.onToolCall?.(tool.name, "error", error);
          this.emit("error", error);
          result = { status: "error", data: null, message: error.message };
        }
        const { renderData: _rd, summary: _s, generateSummaryArgs: _gsa, ...wire } = result;
        results.push({ tool_name: tool.name, call_id: callId, call_uid: uid, result: wire });
      }
    } finally {
      this.settlingQueued = false;
    }
    // The tool may have ended the call; then there is nobody to tell.
    if (results.length && live()) this.reportQueued(results);
    // Calls queued during the batch whose own reply has already finished.
    if (this.started && this.queued.length && !this.awaitingReply && !this.agentSpeaking) void this.runQueued();
  }

  /** The caller spoke over the reply: the queued calls don't run, and the model is told so. */
  private dropQueued(): void {
    const calls = this.queued.splice(0);
    this.awaitingReply = false;
    clearTimeout(this.replyTimer);
    if (!calls.length) return;
    this.reportQueued(calls.map(({ callId, uid, tool }) => ({
      tool_name: tool.name,
      call_id: callId,
      call_uid: uid,
      result: { status: "aborted" as const, data: null, message: "Did not run: the caller interrupted before the reply it was waiting for had finished." },
    })));
  }

  private reportQueued(results: ToolResult[]): void {
    this.adapter.injectText(deferredToolResultsMessage(results).text, { respond: false, role: "system" });
  }
}
