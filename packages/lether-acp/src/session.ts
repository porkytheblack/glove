/**
 * One ACP session: one Lether surface (`openSurface`) on the session's cwd,
 * its event stream mapped onto `session/update` notifications, and its
 * interaction broker answered through `session/request_permission` (and
 * `elicitation/create` for questions, when the client offers forms).
 */
import { isAbsolute } from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import type { ModelSource } from "glove-core";
import {
  isUserRequest, openSurface, redactSecrets, titleFrom, describeTrust,
  type LedgerTask, type LetherEvent, type LetherEventOf, type Mode, type ModelChoice, type ModelRequest, type PendingApproval,
  type PendingInteraction, type PendingQuestion, type Surface,
} from "lether";
import type { ModelCatalogue, ModelEntry } from "./models.js";
import { promptText } from "./prompt.js";
import { applyEdits, describeCall, kindFromCallKind, lineOf, parseInput, readForDiff, type CallView } from "./tools.js";

export const MODES: ReadonlyArray<acp.SessionMode & { id: Mode }> = [
  { id: "default", name: "Default", description: "Reads freely; asks before it edits files or runs commands." },
  { id: "accept-edits", name: "Accept edits", description: "Edits files without asking; asks before it runs commands." },
  { id: "plan", name: "Plan", description: "Read-only: explores and plans, changes nothing." },
  { id: "auto", name: "Auto", description: "Edits and runs commands without asking. Deny rules still hold." },
];

/** What every session of one connection shares. */
export interface SessionContext {
  client: acp.AgentContext;
  capabilities: acp.ClientCapabilities;
  home?: string;
  env: Record<string, string | undefined>;
  models: ModelCatalogue;
  /** A model for a name the settings give a role (`models.lead`), as `assemble` asks. */
  resolveModel: (name: string) => ModelChoice | undefined;
  assemble: { semantic?: boolean; watch?: boolean; stateDir?: string; external?: boolean };
  /** The most model calls one prompt turn may make. */
  maxTurns?: number;
  /** The model adapters' output-token cap, for Lether's `outputLimit`. */
  outputLimit?: number;
  /** Whether the model takes images, for Lether's `vision`. */
  vision?: boolean;
  log: (line: string) => void;
}

export interface OpenRequest {
  root: string;
  /** "new", or the id of a saved session to continue. */
  session: string;
  mcpServers: ReadonlyArray<acp.McpServer>;
}

interface CallState {
  id: string;
  tool: string;
  thread: string;
  view: CallView;
  status: acp.ToolCallStatus;
  /** Absolute paths with their content before the call ran (null: did not exist), for the diff. */
  before: Map<string, string | null>;
  /** Made by the adapter for an approval no tool call announced; settles with the approval. */
  synthetic?: boolean;
}

interface Turn {
  controller: AbortController;
  /** Text was sent in this turn, so a new model response starts on a new paragraph. */
  texted: boolean;
}

const MAX_THOUGHT = 4000;
const MAX_REPLAY_TEXT = 32_000;
const MAX_REPLAY_RESULT = 4000;

const scrub = (text: string): string => redactSecrets(text);

/** Client MCP servers as a `flags` settings level, which Lether treats as the user's own (no trust needed). */
export function mcpFlags(servers: ReadonlyArray<acp.McpServer>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const server of servers) {
    if ("type" in server && server.type === "sse") {
      throw acp.RequestError.invalidParams({ server: server.name }, `MCP server ${server.name} uses SSE, which Lether does not support; use HTTP or stdio.`);
    }
    if ("type" in server && server.type === "http") {
      out[server.name] = { type: "http", url: server.url, headers: Object.fromEntries(server.headers.map((header) => [header.name, header.value])) };
    } else if ("command" in server) {
      out[server.name] = { command: server.command, args: [...server.args], env: Object.fromEntries(server.env.map((variable) => [variable.name, variable.value])) };
    }
  }
  return out;
}

type EventTask = LetherEventOf<"ledger.changed">["tasks"][number];

function planEntry(task: Pick<LedgerTask, "title" | "status" | "reason"> | EventTask): acp.PlanEntry {
  const reason = task.reason ? `: ${task.reason}` : "";
  switch (task.status) {
    case "in_progress": return { content: task.title, status: "in_progress", priority: "medium" };
    case "completed": return { content: task.title, status: "completed", priority: "medium" };
    case "blocked": return { content: `${task.title} (blocked${reason})`, status: "pending", priority: "high" };
    case "cancelled": return { content: `${task.title} (cancelled${reason})`, status: "completed", priority: "low" };
    default: return { content: task.title, status: "pending", priority: "medium" };
  }
}

function resultText(data: unknown, message: string | undefined): string {
  const body = typeof data === "string" ? data : data === undefined || data === null ? "" : JSON.stringify(data) ?? "";
  return [message, body === message ? "" : body].filter(Boolean).join("\n");
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export class AcpSession {
  readonly id: string;
  readonly root: string;
  private surface!: Surface;
  private queue: Promise<void> = Promise.resolve();
  private turn: Turn | undefined;
  private running: Promise<unknown> | undefined;
  private readonly calls = new Map<string, CallState>();
  private readonly approvalCalls = new Map<string, string>();
  private readonly outgoing = new Set<AbortController>();
  /** Per model request: the root's text sent so far. */
  private readonly streamed = new Map<string, string>();
  private readonly threadNames = new Map<string, string>();
  private unsubscribe: Array<() => void> = [];
  private live = false;
  private told = false;
  private titled = false;
  private closed = false;
  private model: ModelEntry;
  private flags: { mcpServers: Record<string, unknown> } | undefined;
  /** The settings' `models.lead`, when it decides the model and the editor's choice cannot. */
  private lockedModel: string | undefined;

  private constructor(private readonly context: SessionContext, root: string, id: string, model: ModelEntry) {
    this.root = root;
    this.id = id;
    this.model = model;
  }

  /** Assemble Lether for the request; `session/new`, `session/load` and `session/resume` all start here. */
  static async open(context: SessionContext, request: OpenRequest): Promise<AcpSession> {
    const initial = context.models.initial;
    if (!initial) throw acp.RequestError.authRequired(undefined, context.models.missing);
    const flags = mcpFlags(request.mcpServers);
    // The id is known only once the surface is open; the session object is needed before, for the callbacks.
    const session = new AcpSession(context, request.root, "", initial);
    await session.attach(request.session, Object.keys(flags).length ? { mcpServers: flags } : undefined, false);
    return session;
  }

  private surfaceOptions(sessionArg: string, flags: { mcpServers: Record<string, unknown> } | undefined, trustNow: boolean) {
    const { context } = this;
    const lead: ModelChoice = (request: ModelRequest): ModelSource => {
      const choice = this.model.choice;
      return typeof choice === "function" ? (choice as (request: ModelRequest) => ModelSource)(request) : choice;
    };
    const elicit = Boolean(context.capabilities.elicitation?.form);
    return {
      root: this.root,
      ...(context.home ? { home: context.home } : {}),
      env: context.env,
      model: lead,
      resolveModel: context.resolveModel,
      ...(flags ? { flags } : {}),
      session: sessionArg,
      // The stored decision only: an untrusted project stays untrusted until the user types /trust.
      trust: "prompt" as const,
      ...(trustNow ? { onTrust: async () => true } : {}),
      ...(context.assemble.semantic !== undefined ? { semantic: context.assemble.semantic } : {}),
      ...(context.assemble.watch !== undefined ? { watch: context.assemble.watch } : {}),
      ...(context.assemble.stateDir ? { stateDir: context.assemble.stateDir } : {}),
      ...(context.maxTurns !== undefined ? { maxTurns: context.maxTurns } : {}),
      ...(context.outputLimit !== undefined ? { outputLimit: context.outputLimit } : {}),
      ...(context.vision !== undefined ? { vision: context.vision } : {}),
      events: { ...(context.assemble.external !== undefined ? { external: context.assemble.external } : {}) },
      interactions: {
        alwaysAllow: (rules: string[]) => {
          for (const rule of rules) {
            const written = this.surface.assembled.alwaysAllow(rule);
            if (!written.ok) context.log(`could not keep the rule ${rule}: ${written.error ?? "unknown error"}`);
          }
        },
        // Without forms in the client, a question cannot be answered mid-turn; the user sees it as a message and answers in the next prompt.
        ...(elicit ? {} : { policy: (request: PendingInteraction) => (request.kind === "question" ? { answer: undefined } : undefined) }),
      },
    };
  }

  private async attach(sessionArg: string, flags: { mcpServers: Record<string, unknown> } | undefined, trustNow: boolean): Promise<void> {
    const surface = await openSurface(this.surfaceOptions(sessionArg, flags, trustNow));
    this.surface = surface;
    const id = surface.assembled.sessionId;
    if (!id) {
      await surface.close();
      throw acp.RequestError.internalError(undefined, "The session could not be saved, so it has no id.");
    }
    if (!this.id) (this as { id: string }).id = id;
    const lead = surface.assembled.project.settings.settings.models.lead;
    // assemble puts a resolvable models.lead in place of the model passed in, so the editor's choice would not apply.
    this.lockedModel = lead && this.context.resolveModel(lead) ? lead : undefined;
    for (const problem of surface.assembled.problems) this.context.log(`${this.id}: ${problem}`);
    this.unsubscribe = [
      surface.events.on((event) => this.onEvent(event)),
      surface.interactions.onRequest((request) => { void this.onInteraction(request); }),
    ];
    this.flags = flags;
  }

  /**
   * Start sending updates: call once the client has the session id. A request
   * on the session proves the client has it, so those call it too, in case
   * they arrive before the deferred call runs.
   */
  goLive(): void {
    if (this.live) return;
    this.live = true;
    this.send({ sessionUpdate: "available_commands_update", availableCommands: this.commands() });
  }

  get mode(): Mode {
    return this.surface.lether.root.mode;
  }

  get trusted(): boolean {
    return this.surface.assembled.trust.state === "trusted";
  }

  modeState(): acp.SessionModeState {
    return { currentModeId: this.mode, availableModes: MODES.map((mode) => ({ ...mode })) };
  }

  configOptions(): acp.SessionConfigOption[] {
    const options: acp.SessionConfigOption[] = [{
      id: "mode", name: "Mode", category: "mode", type: "select", currentValue: this.mode,
      options: MODES.map((mode) => ({ value: mode.id, name: mode.name, description: mode.description })),
    }];
    if (this.lockedModel) {
      options.push({
        id: "model", name: "Model", category: "model", type: "select", currentValue: this.lockedModel,
        description: "Set by models.lead in the Lether settings, which the editor cannot change.",
        options: [{ value: this.lockedModel, name: this.lockedModel }],
      });
    } else {
      options.push({
        id: "model", name: "Model", category: "model", type: "select", currentValue: this.model.id,
        options: this.context.models.entries.map((entry) => ({ value: entry.id, name: entry.name })),
      });
    }
    return options;
  }

  commands(): acp.AvailableCommand[] {
    const out: acp.AvailableCommand[] = this.surface.assembled.commands().map((command) => ({
      name: command.name,
      description: clip(command.description || `${command.kind} from ${command.source}`, 300),
      ...(command.argumentHint ? { input: { hint: command.argumentHint } } : {}),
    }));
    if (!this.trusted) out.push({ name: "trust", description: "Trust this project: let its hooks, MCP servers, tools and settings run (stored in your home), and reopen the session with them." });
    return out;
  }

  /** `session/set_mode` and the mode config option. Takes effect at the next tool call, mid-turn included. */
  setMode(id: string): void {
    const mode = MODES.find((candidate) => candidate.id === id);
    if (!mode) throw acp.RequestError.invalidParams({ modeId: id }, `Unknown mode ${id}. Modes: ${MODES.map((candidate) => candidate.id).join(", ")}.`);
    this.goLive();
    // The root thread's mode is what its permission policy reads on every call (Session.policyFor).
    this.surface.lether.root.mode = mode.id;
    this.send({ sessionUpdate: "current_mode_update", currentModeId: mode.id });
    this.send({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
  }

  setConfigOption(configId: string, value: unknown): acp.SessionConfigOption[] {
    if (typeof value !== "string") throw acp.RequestError.invalidParams({ configId }, `${configId} takes one of its listed values.`);
    if (configId === "mode") {
      this.setMode(value);
      return this.configOptions();
    }
    if (configId === "model") {
      if (this.lockedModel) {
        if (value !== this.lockedModel) throw acp.RequestError.invalidParams({ configId, value }, `The model is set by models.lead (${this.lockedModel}) in the Lether settings.`);
        return this.configOptions();
      }
      const entry = this.context.models.entries.find((candidate) => candidate.id === value);
      if (!entry) throw acp.RequestError.invalidParams({ configId, value }, `Unknown model ${value}.`);
      // Read before every model request, so it applies from the next one.
      this.model = entry;
      return this.configOptions();
    }
    throw acp.RequestError.invalidParams({ configId }, `Unknown option ${configId}. Options: mode, model.`);
  }

  // ── updates ───────────────────────────────────────────────────────────

  private send(update: acp.SessionUpdate): void {
    if (!this.live || this.closed) return;
    const params: acp.SessionNotification = { sessionId: this.id, update };
    this.queue = this.queue
      .then(() => this.context.client.notify(acp.methods.client.session.update, params))
      .catch((cause: unknown) => this.context.log(`${this.id}: could not send an update: ${cause instanceof Error ? cause.message : String(cause)}`));
  }

  /** Resolves once every update queued so far went out. */
  flush(): Promise<void> {
    return this.queue;
  }

  private say(text: string, messageId?: string): void {
    if (!text) return;
    this.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...(messageId ? { messageId } : {}) });
  }

  private think(text: string): void {
    if (!text) return;
    this.send({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: clip(text, MAX_THOUGHT) } });
  }

  private rootThread(thread: string | undefined): boolean {
    return thread === this.surface.lether.root.id;
  }

  private onEvent(event: LetherEvent): void {
    try {
      switch (event.type) {
        case "thread.spawned":
          this.threadNames.set(event.thread, event.name);
          break;
        case "text.delta":
          if (this.rootThread(event.thread)) this.text(event.request, event.text);
          break;
        case "message":
          if (this.rootThread(event.thread)) {
            // Streamed text arrived already; send only what the deltas did not carry (all of it for an adapter that does not stream).
            const sent = this.streamed.get(event.request) ?? "";
            if (event.text.startsWith(sent)) this.text(event.request, event.text.slice(sent.length));
            this.streamed.delete(event.request);
          } else if (event.text.trim()) {
            this.think(`${this.threadNames.get(event.thread) ?? event.thread}: ${event.text}`);
          }
          break;
        case "tool.requested":
          this.announce(event.call, event.tool, event.thread, event.input);
          break;
        case "tool.started": {
          const call = this.calls.get(event.call);
          if (!call) break;
          // Read again now that it is about to run: an earlier call of the same response may have changed the file.
          this.snapshot(call);
          if (call.status === "pending") this.update(call, { status: "in_progress" });
          break;
        }
        case "tool.finished":
          this.finish(event.call, event.ok, event.preview, event.summary);
          break;
        case "approval.requested":
          if (event.call) this.approvalCalls.set(event.id, event.call);
          break;
        case "ledger.changed":
          this.send({ sessionUpdate: "plan", entries: event.tasks.map(planEntry) });
          break;
        case "gate.round":
          this.think(`Not done yet. ${event.message}`);
          break;
        case "question.asked":
          if (!this.context.capabilities.elicitation?.form) {
            this.say(`\n\nQuestion for you: ${event.question}${event.options.length ? `\nOptions: ${event.options.join(" | ")}` : ""}\n(Answer in your next message.)\n\n`);
          }
          break;
        case "hook.blocked":
          this.think(`A ${event.hook} hook blocked ${event.tool ?? "the request"}: ${event.reason}`);
          break;
        default:
          break;
      }
    } catch (cause) {
      this.context.log(`${this.id}: could not map ${event.type}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  private text(request: string, text: string): void {
    if (!text) return;
    const turn = this.turn;
    const first = !this.streamed.has(request);
    this.streamed.set(request, (this.streamed.get(request) ?? "") + text);
    let out = text;
    if (first && turn?.texted) out = `\n\n${text.replace(/^\n+/, "")}`;
    if (turn) turn.texted = true;
    this.say(out, request);
  }

  /** Absolute path for a tool's path, or undefined when it is outside the checkout (the tool refuses those anyway). */
  private absolute(path: string): string | undefined {
    try {
      return this.surface.lether.session.workbench.resolve(path);
    } catch {
      return undefined;
    }
  }

  private locations(call: CallState): acp.ToolCallLocation[] {
    const out: acp.ToolCallLocation[] = [];
    for (const item of call.view.paths) {
      const path = this.absolute(item.path);
      if (!path) continue;
      let line = item.line;
      if (line === undefined && call.view.edits) {
        const first = call.view.edits.find((edit) => edit.path === item.path);
        const before = call.before.get(path);
        if (first && typeof before === "string") line = lineOf(before, first.old);
      }
      out.push({ path, ...(line !== undefined ? { line } : {}) });
    }
    return out;
  }

  /** The diff the call would make (before it ran) or made (after). */
  private diffs(call: CallState, after: boolean): acp.ToolCallContent[] {
    const out: acp.ToolCallContent[] = [];
    if (call.view.write) {
      const path = this.absolute(call.view.write.path);
      if (!path) return out;
      const before = call.before.get(path);
      const now = after ? readForDiff(path) : call.view.write.content;
      if (before !== undefined && typeof now === "string") out.push({ type: "diff", path, oldText: before, newText: now });
      return out;
    }
    if (!call.view.edits) return out;
    const byPath = new Map<string, Array<{ old: string; new: string; all?: boolean }>>();
    for (const edit of call.view.edits) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit]);
    for (const [relative, edits] of byPath) {
      const path = this.absolute(relative);
      if (!path) continue;
      const before = call.before.get(path);
      if (typeof before === "string") {
        const now = after ? readForDiff(path) : applyEdits(before, edits);
        if (typeof now === "string" && now !== before) out.push({ type: "diff", path, oldText: before, newText: now });
      } else if (!after) {
        // The file could not be read for the diff: show the replacements themselves.
        for (const edit of edits) out.push({ type: "diff", path, oldText: edit.old, newText: edit.new });
      }
    }
    return out;
  }

  private announce(id: string, tool: string, thread: string, input: string): void {
    if (this.calls.has(id)) return;
    const parsed = parseInput(input);
    const view = describeCall(tool, parsed);
    if (!this.rootThread(thread)) view.title = `${this.threadNames.get(thread) ?? thread}: ${view.title}`;
    const call: CallState = { id, tool, thread, view, status: "pending", before: new Map() };
    this.snapshot(call);
    this.calls.set(id, call);
    const content = this.diffs(call, false);
    this.send({
      sessionUpdate: "tool_call", toolCallId: id, title: view.title, kind: view.kind, status: "pending",
      locations: this.locations(call), rawInput: parsed ?? input, ...(content.length ? { content } : {}),
    });
  }

  /** The files an edit or write will change, as they are now. Event listeners run synchronously, before the tool is handed its input. */
  private snapshot(call: CallState): void {
    call.before.clear();
    for (const item of [...(call.view.write ? [call.view.write.path] : []), ...(call.view.edits ?? []).map((edit) => edit.path)]) {
      const path = this.absolute(item);
      if (path && !call.before.has(path)) {
        const text = readForDiff(path);
        if (text !== undefined) call.before.set(path, text);
      }
    }
  }

  private update(call: CallState, fields: Omit<acp.ToolCallUpdate, "toolCallId">): void {
    if (fields.status) call.status = fields.status;
    this.send({ sessionUpdate: "tool_call_update", toolCallId: call.id, ...fields });
  }

  private finish(id: string, ok: boolean, preview: string, summary: string): void {
    const call = this.calls.get(id);
    if (!call) return;
    const diffs = ok ? this.diffs(call, true) : [];
    const content: acp.ToolCallContent[] = diffs.length ? diffs : preview ? [{ type: "content", content: { type: "text", text: preview } }] : [];
    this.update(call, { status: ok ? "completed" : "failed", content, locations: this.locations(call), rawOutput: { summary } });
    this.calls.delete(id);
  }

  /** Fail every call of this session still open: v1 has no cancelled status for a tool call. */
  private failOpen(note: string): void {
    for (const call of [...this.calls.values()]) {
      this.update(call, { status: "failed", content: [{ type: "content", content: { type: "text", text: note } }] });
      this.calls.delete(call.id);
    }
  }

  // ── interactions ──────────────────────────────────────────────────────

  private async onInteraction(request: PendingInteraction): Promise<void> {
    // After session/cancel the editor is owed no new prompts for the cancelled turn: a call the
    // turn reaches before it notices the abort is refused here.
    if (this.closed || this.turn?.controller.signal.aborted) {
      this.surface.interactions.cancel(request.id, "the turn was cancelled in the editor, so the editor was not asked");
      return;
    }
    try {
      if (request.kind === "approval") await this.permission(request);
      else await this.question(request);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.context.log(`${this.id}: ${request.id}: ${message}`);
      // Whatever went wrong, the turn must not wait forever: deny, or leave the question unanswered.
      this.surface.interactions.cancel(request.id, request.kind === "approval" ? `the editor answered the permission request with an error, not a choice (${clip(scrub(message), 200)})` : `the editor answered the question with an error (${clip(scrub(message), 200)})`);
    }
  }

  private async permission(request: PendingApproval): Promise<void> {
    let callId = this.approvalCalls.get(request.id);
    this.approvalCalls.delete(request.id);
    let call = callId ? this.calls.get(callId) : undefined;
    if (!call) {
      // An approval no tool call announced (a command's own shell line, say): show it as a call of its own.
      callId = `${this.id}:${request.id}`;
      call = {
        id: callId, tool: request.tool, thread: request.thread, status: "pending", before: new Map(), synthetic: true,
        view: { title: request.description, kind: kindFromCallKind(request.callKind), paths: request.paths.map((path) => ({ path })) },
      };
      this.calls.set(callId, call);
      this.send({ sessionUpdate: "tool_call", toolCallId: callId, title: call.view.title, kind: call.view.kind, status: "pending", locations: this.locations(call), rawInput: parseInput(request.input) ?? request.input });
    }
    const options: acp.PermissionOption[] = [{ optionId: "allow", name: "Allow", kind: "allow_once" }];
    if (request.alwaysAllow.length) options.push({ optionId: "allow-always", name: `Always allow ${request.alwaysAllow.join(", ")}`, kind: "allow_always" });
    options.push({ optionId: "reject", name: "Reject", kind: "reject_once" });
    const explain = [`${request.description}`, `Why Lether asks: ${request.reason}`, ...(request.alwaysAllowNote ? [request.alwaysAllowNote] : [])].join("\n");
    const diffs = this.diffs(call, false);
    const toolCall: acp.ToolCallUpdate = {
      toolCallId: call.id, title: call.view.title, kind: call.view.kind === "other" ? kindFromCallKind(request.callKind) : call.view.kind,
      locations: this.locations(call), content: [...diffs, { type: "content", content: { type: "text", text: explain } }],
    };
    await this.flush();
    const controller = new AbortController();
    this.outgoing.add(controller);
    let response: acp.RequestPermissionResponse;
    try {
      response = await this.context.client.request(acp.methods.client.session.requestPermission, { sessionId: this.id, toolCall, options }, { cancellationSignal: controller.signal });
    } finally {
      this.outgoing.delete(controller);
    }
    const outcome = response.outcome;
    const chosen = outcome.outcome === "selected" ? options.find((option) => option.optionId === outcome.optionId) : undefined;
    const decision = chosen?.optionId === "allow" ? "allow" : chosen?.optionId === "allow-always" ? "allow-always" : "deny";
    // What the model is told: the option the person picked, by its label, or how the request ended.
    const note = outcome.outcome === "cancelled" ? "the editor cancelled the permission request before anyone chose"
      : !chosen ? `the editor answered with an option Lether did not offer (${clip(scrub(String(outcome.optionId)), 80)})`
      : decision === "deny" ? `they chose "${chosen.name}" in the editor`
      : undefined;
    // Only a choice the person made is an answer; a request the editor cancelled or answered with an option
    // Lether did not offer is withdrawn. After session/cancel, cancelAll has settled it already and both report
    // there is nothing open, which is fine.
    if (chosen) this.surface.interactions.respond(request.id, { decision, ...(note ? { note } : {}) });
    else this.surface.interactions.cancel(request.id, note);
    if (call.synthetic) {
      this.update(call, { status: decision === "deny" ? "failed" : "completed" });
      this.calls.delete(call.id);
    }
  }

  private async question(request: PendingQuestion): Promise<void> {
    const controller = new AbortController();
    this.outgoing.add(controller);
    let response: acp.CreateElicitationResponse;
    try {
      response = await this.context.client.request(acp.methods.client.elicitation.create, {
        mode: "form",
        sessionId: this.id,
        message: request.question,
        requestedSchema: {
          type: "object",
          properties: {
            answer: {
              type: "string", title: "Answer",
              ...(request.options.length ? { description: `Suggested: ${request.options.join(" | ")}` } : {}),
            },
          },
          required: ["answer"],
        },
      }, { cancellationSignal: controller.signal });
    } finally {
      this.outgoing.delete(controller);
    }
    const content = response.action === "accept" && "content" in response ? (response.content as Record<string, unknown> | undefined) : undefined;
    const answer = typeof content?.answer === "string" ? content.answer : undefined;
    this.surface.interactions.respond(request.id, { ...(answer ? { answer } : {}) });
  }

  // ── turns ─────────────────────────────────────────────────────────────

  /** Tell the user, once, what an untrusted project was not allowed to run. */
  private trustNotice(): void {
    if (this.told) return;
    this.told = true;
    if (this.trusted) return;
    this.say(`${describeTrust(this.surface.assembled.trust)}\n\nType /trust to trust this project (the decision is stored in your home and the session reopens with it).\n\n`);
  }

  async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    if (this.turn || this.running) throw acp.RequestError.invalidRequest(undefined, "A prompt is already running in this session; cancel it first.");
    this.goLive();
    const turn: Turn = { controller: new AbortController(), texted: false };
    this.turn = turn;
    const run = this.play(params, turn);
    this.running = run;
    try {
      return await run;
    } finally {
      this.running = undefined;
    }
  }

  private async play(params: acp.PromptRequest, turn: Turn): Promise<acp.PromptResponse> {
    const { signal } = turn.controller;
    try {
      this.trustNotice();
      const prompt = promptText(params.prompt, this.root);
      if (prompt.dropped.length) this.say(`Not passed to the agent: ${prompt.dropped.join("; ")}.\n\n`);
      if (!prompt.text.trim()) {
        this.say("The prompt had no text for the agent.");
        return { stopReason: "end_turn" };
      }
      if (!this.titled) {
        this.titled = true;
        this.send({ sessionUpdate: "session_info_update", title: titleFrom(prompt.typed || prompt.text), updatedAt: new Date().toISOString() });
      }
      let request = prompt.text;
      const command = /^\s*\/(\S+)/.exec(prompt.typed)?.[1];
      if (command === "trust" && !this.trusted) {
        await this.trustProject();
        return { stopReason: "end_turn" };
      }
      if (command) {
        const expansion = await this.surface.assembled.expand(prompt.typed);
        if (expansion?.error) {
          this.say(`/${command}: ${expansion.error}`);
          return { stopReason: "end_turn" };
        }
        if (expansion) {
          if (expansion.notRun.length) this.say(`/${command}: not run (the project is not trusted, or the rules refused): ${expansion.notRun.join("; ")}\n\n`);
          request = expansion.prompt + prompt.text.slice(prompt.typed.length);
        }
      }
      if (signal.aborted) return { stopReason: "cancelled" };
      const result = await this.surface.lether.run(request, signal);
      if (signal.aborted) return { stopReason: "cancelled" };
      const tail: string[] = [];
      if (!result.complete && result.problems.length && !result.questions?.length) {
        tail.push(`Lether's completion gate is not satisfied${result.rounds ? ` after ${result.rounds} round${result.rounds === 1 ? "" : "s"}` : ""}:\n${result.problems.map((problem) => `- ${problem}`).join("\n")}`);
      }
      if (result.report && result.report !== "No files changed.") tail.push(result.report);
      if (tail.length) this.say(`${turn.texted ? "\n\n" : ""}---\n${tail.join("\n\n")}`);
      if (/^Reached the maximum number of turns/.test(result.text)) return { stopReason: "max_turn_requests" };
      if (result.stopped && /token budget/.test(result.stopped)) return { stopReason: "max_tokens" };
      // The reply hit the model's output limit (after Lether's retries): ACP's own reason for that.
      if (result.cutOff) return { stopReason: "max_tokens" };
      return { stopReason: "end_turn" };
    } catch (cause) {
      if (signal.aborted) return { stopReason: "cancelled" };
      const message = scrub(cause instanceof Error ? cause.message : String(cause));
      this.context.log(`${this.id}: the turn failed: ${message}`);
      throw acp.RequestError.internalError(undefined, clip(message, 500));
    } finally {
      if (signal.aborted) this.failOpen("Cancelled.");
      await this.flush();
      if (this.turn === turn) this.turn = undefined;
    }
  }

  /** `session/cancel`: stop the turn, deny what waits for the user, and withdraw requests sent to the editor. */
  cancel(): void {
    this.turn?.controller.abort();
    this.surface.interactions.cancelAll("The user cancelled the turn.");
    for (const controller of [...this.outgoing]) controller.abort();
  }

  private async trustProject(): Promise<void> {
    const mode = this.mode;
    const flags = this.flags;
    for (const stop of this.unsubscribe.splice(0)) stop();
    const reopening = "The session is reopening with the project trusted.";
    this.surface.interactions.close(reopening);
    await this.surface.close(reopening);
    await this.attach(this.id, flags, true);
    this.surface.lether.root.mode = mode;
    this.told = true;
    this.say(this.trusted ? "The project is trusted now; its configuration is loaded." : `The project is still not trusted:\n${describeTrust(this.surface.assembled.trust)}`);
    this.send({ sessionUpdate: "available_commands_update", availableCommands: this.commands() });
  }

  /** `session/load`: send the saved conversation, then the plan. */
  async replay(): Promise<void> {
    const glove = await this.surface.lether.glove();
    const messages = await glove.store.getMessages();
    const results = new Map<string, { ok: boolean; text: string }>();
    for (const message of messages) {
      for (const result of message.tool_results ?? []) {
        if (result.call_id) results.set(result.call_id, { ok: result.result.status === "success", text: resultText(result.result.data, result.result.message) });
      }
    }
    let index = 0;
    for (const message of messages) {
      index++;
      if (message.sender === "user") {
        if (!isUserRequest(message)) continue;
        const text = (message.pre_modified_text ?? message.text).split("\n\n<hook-context>")[0]!;
        this.send({ sessionUpdate: "user_message_chunk", content: { type: "text", text: clip(text, MAX_REPLAY_TEXT) }, messageId: message.id ?? `user_${index}` });
        continue;
      }
      if (message.framework_context) continue;
      if (message.text) this.send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: clip(message.text, MAX_REPLAY_TEXT) }, messageId: message.id ?? `agent_${index}` });
      for (const [position, toolCall] of (message.tool_calls ?? []).entries()) {
        const input = toolCall.input_args && typeof toolCall.input_args === "object" ? (toolCall.input_args as Record<string, unknown>) : undefined;
        const view = describeCall(toolCall.tool_name, input);
        const id = toolCall.id ?? `replay_${index}_${position}`;
        const result = toolCall.id ? results.get(toolCall.id) : undefined;
        const locations = view.paths.flatMap((item) => {
          const path = this.absolute(item.path);
          return path ? [{ path, ...(item.line !== undefined ? { line: item.line } : {}) }] : [];
        });
        this.send({
          sessionUpdate: "tool_call", toolCallId: id, title: view.title, kind: view.kind, status: result ? (result.ok ? "completed" : "failed") : "failed",
          locations, rawInput: input ?? toolCall.input_args,
          ...(result?.text ? { content: [{ type: "content", content: { type: "text", text: clip(scrub(result.text), MAX_REPLAY_RESULT) } }] } : {}),
        });
      }
    }
    const tasks = this.surface.lether.session.ledger.tasks;
    if (tasks.length) this.send({ sessionUpdate: "plan", entries: tasks.map(planEntry) });
    await this.flush();
  }

  /** Stop the turn and close the surface. Safe to call twice. */
  async close(reason = "The session closed."): Promise<void> {
    if (this.closed) return;
    this.cancel();
    if (this.running) {
      // Let the turn notice the abort and settle; a stuck one does not hold the close up.
      await Promise.race([this.running.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5000).unref())]);
    }
    await this.flush();
    this.closed = true;
    for (const stop of this.unsubscribe.splice(0)) stop();
    // Closed first, so an approval a background thread asks for while the session is disposed is
    // denied at once instead of holding the dispose up.
    this.surface.interactions.close(reason);
    await this.surface.close(reason);
  }
}

/** A session root the client may name: an absolute path to an existing directory, not the filesystem root. */
export function sessionRoot(cwd: unknown, statDir: (path: string) => boolean): string {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw acp.RequestError.invalidParams({ cwd }, "cwd must be an absolute path.");
  if (!statDir(cwd)) throw acp.RequestError.invalidParams({ cwd }, `cwd ${cwd} is not a directory.`);
  return cwd;
}
