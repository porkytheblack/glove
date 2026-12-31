import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AgentEvent, IGloveRunnable, Message, SubscriberAdapter, Tool } from "glove-core";
import { RealtimeAgent, type RealtimeAgentConfig } from "glove-voice-s2s";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { FOUNDRY_SPOKEN_RUN, type AgentHandlerContext } from "./definition.js";
import { renderDeliveries, type FoundryDelegationUpdate } from "./delegation.js";
import { renderMeshMessages, type FoundryMeshMessage } from "./mesh.js";
import type { FoundryTerminalTold } from "./terminal-run.js";
import type { FoundryVaultTold } from "./vault-run.js";
import { VoiceEventDelivery, type VoiceCallEvents } from "./voice-events.js";

export { defaultEventTranscript, type VoiceCallEvents, type VoiceEventContext } from "./voice-events.js";

/**
 * Foundry tools that have no place in a spoken conversation. Durable,
 * long-running or bookkeeping work belongs to a delegate, not the call.
 */
export const VOICE_EXCLUDED_FOUNDRY_TOOLS: ReadonlyArray<string> = Object.freeze([
  "glove_foundry_spawn",
  "glove_foundry_sleep",
  "glove_foundry_background",
  "glove_foundry_schedules",
  "glove_foundry_conversations",
  "glove_foundry_workspace",
  "glove_foundry_shared_inbox",
  "glove_foundry_tasks",
  "glove_foundry_environment",
]);

/** How long a delegation update may wait for a pause in speech before it is spoken anyway. */
const MAX_UPDATE_HOLD_MS = 8_000;

/**
 * Where a call's audio comes from and goes to: a WebSocket the browser
 * connects to, a LiveKit room, a phone bridge. `voiceCall` starts the
 * realtime session, then hands it to the room.
 */
export interface FoundryVoiceRoom {
  /** Connect the session to callers. Call `joined()` and `left()` as they come and go. */
  open(call: FoundryVoiceCall): void | Promise<void>;
  /** The call is over: release ports and connections. */
  close(): void | Promise<void>;
}

export interface FoundryVoiceCall {
  /** The live session: feed it caller audio, listen to its `audio` and speech events. */
  readonly realtime: RealtimeAgent;
  readonly runId: string;
  /** Record an event on the run's trace. */
  readonly emit: (event: { type: string; data?: unknown }) => void;
  /** A caller connected. The first one hears the greeting. */
  joined(): void;
  /** A caller went away. The call ends after `idleMs` with nobody connected. */
  left(): void;
  /** The caller typed instead of speaking: saved to the transcript and answered. */
  say(text: string): void;
  /** Hear of each terminal the agent opens during the call, for a page that can show it: nobody can hear a link. */
  onTerminalOpened(listener: (terminal: { readonly id: string; readonly url: string }) => void): void;
  /** Hang up now. */
  end(reason: string): void;
}

export interface VoiceCallOptions {
  /**
   * The room the call happens in. Rooms are usually per call (a port and a
   * token, a LiveKit room name), so this can be a function of the run.
   */
  readonly room:
    | FoundryVoiceRoom
    | ((context: AgentHandlerContext) => FoundryVoiceRoom | Promise<FoundryVoiceRoom>);
  /**
   * What to tell the model when the first caller joins, such as "Greet the
   * caller in one short sentence." Omit it to wait for the caller to speak.
   */
  readonly greeting?: string;
  /** End the call after this long with nobody connected. Default 2 minutes. */
  readonly idleMs?: number;
  /** End the call after this long in any case. Default 30 minutes. */
  readonly maxDurationMs?: number;
  /**
   * Wait this long after the session connects before opening the room. The
   * adapters in glove-voice-s2s connect once the provider has confirmed the
   * session, so this is for one that doesn't. Default 0.
   */
  readonly openDelayMs?: number;
  /**
   * Save what both sides say to the conversation's store. Default true. It
   * can't be off when the voice model hands its requests over to the agent
   * (GPT-Live with `delegation: "client"`), whose model reads them there.
   */
  readonly transcript?: boolean;
  /**
   * Passed to RealtimeAgent: an explicit `adapter`, `voice`, `instructions`,
   * `excludeTools` (added to the defaults), `onToolCall` and `host`.
   *
   * `host` is on for a call: with a provider that has no turns (GPT-Live) it
   * tells the pauses, brings the agent back after a barge-in and joins what
   * is said into whole utterances, and it sends silence when the caller's
   * microphone stops. Pass `false` when your room or adapter does that itself.
   *
   * With a voice model that hands its requests over, each one runs as a turn
   * of the agent's own loop, on the `textModel` of its `s2sDrivenModel(...)`.
   * The tools kept off the call are kept from those turns too.
   */
  readonly realtime?: Omit<RealtimeAgentConfig, "agent" | "transcript">;
  /** How a delegation update is put to the model. Return null to keep it silent. */
  readonly announce?: (update: FoundryDelegationUpdate) => string | null;
  /** How a message from a peer on the mesh Foundry hosts is put to the model. Return null to keep it silent. */
  readonly announceMesh?: (message: FoundryMeshMessage) => string | null;
  /** How what people did on a terminal is put to the model. Return null to keep it silent. */
  readonly announceTerminal?: (told: FoundryTerminalTold) => string | null;
  /** How the end of a call that waited for the person's yes, or a secret they saved, is put to the model. Return null to keep it silent. */
  readonly announceVault?: (told: FoundryVaultTold) => string | null;
  /**
   * A run that is not a call: a delegation result, a peer's reply on the
   * mesh, an answer on a terminal, or news from the vault, that arrived after
   * the caller hung up. By default it is saved to the conversation, so the
   * next call starts knowing it.
   */
  readonly offCall?: (agent: IGloveRunnable, context: AgentHandlerContext) => unknown;
  /**
   * Tell addressed events (agent messages and transmissions) on the call:
   * the ones `accept` takes wait for a pause, are prepared from current facts
   * just before they are told, go to the model as system context rather than
   * as the caller, and keep a durable receipt so that no restart tells one
   * twice. A run started only by such events, with no call to tell them on,
   * opens no room: `afterCall` handles them, or they stay pending.
   */
  readonly events?: VoiceCallEvents;
}

export interface VoiceCallResult {
  readonly endedBecause: string;
  readonly durationMs: number;
  /** How many times the agent spoke. */
  readonly turns: number;
  /** Delegation updates, mesh messages, answers on terminals and news from the vault put to the caller during the call. */
  readonly updatesSpoken: number;
  /** Addressed events told on the call (accepted by the provider, which is not proof they were heard). */
  readonly eventsTold?: number;
}

/** Who can answer another agent on this call. */
export interface AnnounceOptions {
  /** The voice model has no tools: the agent's own loop answers for it. */
  readonly handsOver?: boolean;
}

const BACKEND_ANSWERS = [
  "If you already know the answer, have the backend pass it on.",
  "Otherwise ask the caller, then have the backend pass on what they say.",
];

/** The default way a delegation update is put to the model mid-call. */
export function announceDelegationUpdate(update: FoundryDelegationUpdate, options: AnnounceOptions = {}): string {
  if (update.kind === "result") {
    return [
      `The ${update.agent} agent finished "${update.task}" (delegation ${update.delegationId}).`,
      `Its result: ${update.result}`,
      "Tell the caller what matters, briefly and in plain speech.",
    ].join("\n");
  }
  if (update.kind === "question") {
    return [
      `The ${update.agent} agent, working on "${update.task}", asks: ${update.question}`,
      ...(options.handsOver ? BACKEND_ANSWERS : [
        `If you already know the answer, reply with glove_foundry_reply (delegation ${update.delegationId}).`,
        "Otherwise ask the caller, then reply with their answer.",
      ]),
    ].join("\n");
  }
  return [
    `The ${update.agent} agent could not finish "${update.task}" (delegation ${update.delegationId}): ${update.error}`,
    "Let the caller know, briefly.",
  ].join("\n");
}

/** The default way a message from a peer on the mesh is put to the model mid-call. */
export function announceMeshMessage(message: FoundryMeshMessage, options: AnnounceOptions = {}): string {
  const who = `${message.from.name} (${message.from.agentId})`;
  if (message.kind === "reply") {
    return [
      `${who} replied to what you sent them (thread ${message.threadId}):`,
      message.content,
      "Tell the caller what matters, briefly and in plain speech.",
    ].join("\n");
  }
  if (message.kind === "failed") {
    return [
      `${who} could not finish (thread ${message.threadId}): ${message.content}`,
      "Let the caller know, briefly.",
    ].join("\n");
  }
  return [
    `${who} asks (thread ${message.threadId}): ${message.content}`,
    ...(options.handsOver ? BACKEND_ANSWERS : [
      `If you already know the answer, reply with glove_mesh_send_message to "${message.from.agentId}" with in_reply_to "${message.id}".`,
      "Otherwise ask the caller, then reply with their answer.",
    ]),
  ].join("\n");
}

/** The default way what people did on a terminal is put to the model mid-call. */
export function announceTerminal(told: FoundryTerminalTold): string {
  return `${told.note}\nSay what matters about it, briefly and in plain speech.`;
}

/** The default way news from the vault is put to the model mid-call. */
export function announceVault(told: FoundryVaultTold): string {
  return `${told.note}\nSay what matters about it, briefly and in plain speech.`;
}

/** Runs that no call is there for: what they bring is kept for the next one. */
const NOT_A_CALL: ReadonlySet<string | undefined> = new Set(["delegation", "mesh", "terminal", "vault"]);

function gatedTools(agent: IGloveRunnable): string[] {
  return agent.tools
    .filter((tool) => (tool as Tool<unknown>).requiresPermission !== undefined && (tool as Tool<unknown>).requiresPermission !== false)
    .map((tool) => tool.name);
}

/** What another agent sent, kept as an event: the caller did not say it. */
const fromAgent = (text: string): Message => ({ sender: "user", framework_context: "event", text });

/**
 * Run an agent as a live voice call: use it as a definition's `run`.
 *
 * The agent's prompt, tools and context configure a realtime speech session
 * (its model must be `s2sDrivenModel(...)`, or pass `realtime.adapter`). The
 * room connects callers. What both sides say is saved to the conversation.
 * Delegation results and questions, messages from peers on the mesh, and
 * answers on the agent's terminals are spoken at the next pause instead of
 * waiting for the call to end. Foundry's bookkeeping tools and any tool that
 * needs an approval are kept off the call; delegate that work instead.
 *
 * GPT-Live can leave the thinking to the agent: with `delegation: "client"`
 * and a `textModel` in `s2sDrivenModel(...)`, each request it hands over runs
 * a turn of the agent's own loop in this conversation. A turn that is running
 * when the call ends is finished first, unless the run is cancelled.
 */
export function voiceCall(options: VoiceCallOptions) {
  const run = async (agent: IGloveRunnable, context: AgentHandlerContext): Promise<VoiceCallResult | unknown> => {
    if (NOT_A_CALL.has(context.request.source?.kind)) {
      if (options.offCall) return options.offCall(agent, context);
      await agent.store.appendMessages([fromAgent(context.messageText)]);
      return { endedBecause: "not a call", durationMs: 0, turns: 0, updatesSpoken: 0 } satisfies VoiceCallResult;
    }
    const events = options.events;
    const callId = randomUUID();
    // Started only by events this call tells, with nobody calling: no room.
    if (events && context.eventTurn && (context.events ?? []).length > 0
      && (context.events ?? []).every((event) => events.accept(senderEvent(event)))) {
      const offCall = new VoiceEventDelivery({ events, agent, context, callId, keepTranscript: options.transcript !== false });
      const stop = context.onEvent((handled) => offCall.handle(handled), events.accept);
      await stop();
      await offCall.finish();
      return { endedBecause: "not a call", durationMs: 0, turns: 0, updatesSpoken: 0, eventsTold: 0 } satisfies VoiceCallResult;
    }

    const startedAt = Date.now();
    const excludeTools = [...new Set([
      ...VOICE_EXCLUDED_FOUNDRY_TOOLS,
      ...gatedTools(agent),
      ...(options.realtime?.excludeTools ?? []),
    ])];
    // Visible in the run's trace: what the call could not reach.
    context.emit({ type: "foundry.voice.tools.excluded", data: { tools: excludeTools } });
    const realtime = new RealtimeAgent({ ...options.realtime, host: options.realtime?.host ?? true, agent, excludeTools, transcript: false });
    const keepTranscript = options.transcript !== false;
    if (realtime.delegates && !keepTranscript) {
      throw new Error(
        "voiceCall: the voice model hands its requests over to the agent, whose model reads what was said in the conversation's store. " +
          'Leave `transcript` on, or let the provider do the thinking with delegation: "responses".',
      );
    }
    // Through the session: while the agent's own loop runs a turn, saves wait for its end.
    const save = (messages: Message[]): void => {
      if (!keepTranscript) return;
      realtime.save(messages).catch((cause: unknown) => {
        context.emit({
          type: "foundry.voice.transcript.error",
          data: { message: cause instanceof Error ? cause.message : String(cause) },
        });
      });
    };

    let turns = 0;
    let updatesSpoken = 0;
    let agentSpeaking = false;
    let userSpeaking = false;
    let connected = 0;
    let callEnded = false;
    const eventDelivery = events
      ? new VoiceEventDelivery({
          events, agent, context, callId, keepTranscript,
          save: (messages) => realtime.save(messages),
          live: {
            quiet: () => !callEnded && realtime.isConnected && connected > 0 && !agentSpeaking && !userSpeaking,
            inject: (text, respond) => realtime.inject(text, { respond, role: "system" }),
          },
        })
      : undefined;
    realtime.on("user_said", (text) => save([{ sender: "user", text }]));
    realtime.on("agent_said", (text) => {
      turns++;
      save([{ sender: "agent", text }]);
    });
    realtime.on("error", (error) => {
      context.emit({ type: "foundry.voice.error", data: { message: error.message } });
    });
    realtime.on("tool_started", (name) => context.emit({ type: "foundry.voice.tool", data: { name, phase: "start" } }));
    realtime.on("tool_finished", (name) => context.emit({ type: "foundry.voice.tool", data: { name, phase: "done" } }));
    realtime.on("delegation_started", (ids) => context.emit({ type: "foundry.voice.request.started", data: { ids } }));
    realtime.on("delegation_finished", ({ ids, error }) => context.emit({
      type: "foundry.voice.request.finished",
      data: { ids, ...(error ? { error: error.message } : {}) },
    }));

    // Delegation updates, mesh messages, answers on terminals and news from the
    // vault wait for a pause: never over the caller or the agent.
    const handsOver = realtime.delegates;
    const announce = options.announce ?? ((update) => announceDelegationUpdate(update, { handsOver }));
    const announceMesh = options.announceMesh ?? ((message) => announceMeshMessage(message, { handsOver }));
    const announceTold = options.announceTerminal ?? announceTerminal;
    const announceNews = options.announceVault ?? announceVault;
    type Heard = { readonly update: FoundryDelegationUpdate } | { readonly mesh: FoundryMeshMessage } | { readonly told: FoundryTerminalTold } | { readonly vault: FoundryVaultTold };
    const queue: Heard[] = [];
    const meshSide = (message: FoundryMeshMessage) => (message.threadId === context.conversationId ? "recipient" as const : "starter" as const);
    /** What a batch adds to the transcript, so later turns can use the details. */
    const rendered = (batch: ReadonlyArray<Heard>): string => {
      const updates = batch.flatMap((item) => ("update" in item ? [item.update] : []));
      const messages = batch.flatMap((item) => ("mesh" in item ? [item.mesh] : []));
      return [
        updates.length ? renderDeliveries(updates) : "",
        messages.length ? renderMeshMessages(messages, meshSide) : "",
        ...batch.flatMap((item) => ("told" in item ? [item.told.note] : "vault" in item ? [item.vault.note] : [])),
      ].filter(Boolean).join("\n\n");
    };
    let heldSince = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const pump = (): void => {
      if (queue.length === 0 || !realtime.isConnected) return;
      const waited = Date.now() - heldSince;
      if ((agentSpeaking || userSpeaking) && waited < MAX_UPDATE_HOLD_MS) {
        if (!retry) {
          retry = setTimeout(() => {
            retry = undefined;
            pump();
          }, 250);
        }
        return;
      }
      const batch = queue.splice(0);
      // The full update joins the transcript, so later turns can use the details.
      save([fromAgent(rendered(batch))]);
      const text = batch
        .map((item) => ("update" in item ? announce(item.update) : "mesh" in item ? announceMesh(item.mesh) : "told" in item ? announceTold(item.told) : announceNews(item.vault)))
        .filter((line): line is string => Boolean(line))
        .join("\n\n");
      if (text) realtime.inject(text, { respond: true });
      updatesSpoken += batch.length;
      context.emit({
        type: "foundry.voice.updates.spoken",
        data: {
          delegationIds: batch.flatMap((item) => ("update" in item ? [item.update.delegationId] : [])),
          threadIds: batch.flatMap((item) => ("mesh" in item ? [item.mesh.threadId] : [])),
          terminalIds: batch.flatMap((item) => ("told" in item ? [item.told.terminalId] : [])),
          vaultIds: batch.flatMap((item) => ("vault" in item ? [item.vault.id] : [])),
        },
      });
    };
    realtime.adapter.on("agent_speech_started", () => { agentSpeaking = true; eventDelivery?.responding(); });
    realtime.adapter.on("agent_speech_stopped", () => { agentSpeaking = false; pump(); eventDelivery?.pump(); });
    realtime.adapter.on("user_speech_started", () => { userSpeaking = true; });
    realtime.adapter.on("user_speech_stopped", () => { userSpeaking = false; pump(); eventDelivery?.pump(); });
    realtime.adapter.on("interrupted", () => { agentSpeaking = false; });
    const hear = (items: ReadonlyArray<Heard>): void => {
      if (queue.length === 0) heldSince = Date.now();
      queue.push(...items);
      pump();
    };
    const stopUpdates = context.onDelegationUpdate((updates) => hear(updates.map((update) => ({ update }))));
    const stopMesh = context.onMeshMessage((messages) => hear(messages.map((mesh) => ({ mesh }))));
    const stopTerminals = context.onTerminal((all) => hear(all.map((told) => ({ told }))));
    const stopVault = context.onVault((all) => hear(all.map((vault) => ({ vault }))));
    const stopEvents = eventDelivery ? context.onEvent((handled) => eventDelivery.handle(handled), events!.accept) : undefined;
    const stopListening = async (): Promise<void> => {
      await Promise.all([stopUpdates(), stopMesh(), stopTerminals(), stopVault(), stopEvents?.()]);
    };

    const room = typeof options.room === "function" ? await options.room(context) : options.room;
    const idleMs = options.idleMs ?? 120_000;
    const maxDurationMs = options.maxDurationMs ?? 30 * 60_000;
    let finish!: (reason: string) => void;
    const ended = new Promise<string>((resolveEnded) => {
      let done = false;
      finish = (reason) => {
        if (done) return;
        done = true;
        resolveEnded(reason);
      };
    });
    const subscribers: SubscriberAdapter[] = [];
    let greeted = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish("idle"), idleMs);
    };
    const call: FoundryVoiceCall = {
      realtime,
      runId: context.runId,
      emit: context.emit,
      joined() {
        connected++;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = undefined;
        context.emit({ type: "foundry.voice.caller.joined", data: { connected } });
        if (!greeted && options.greeting) {
          greeted = true;
          realtime.inject(options.greeting, { respond: true });
        }
        pump();
        eventDelivery?.pump();
      },
      left() {
        connected = Math.max(0, connected - 1);
        context.emit({ type: "foundry.voice.caller.left", data: { connected } });
        if (connected === 0) armIdle();
      },
      say(text) {
        save([{ sender: "user", text }]);
        realtime.inject(text, { respond: true });
      },
      onTerminalOpened(listener) {
        const subscriber: SubscriberAdapter = {
          async record(type, data) {
            if (type !== "terminal_opened") return;
            const { id, url } = data as { id: string; url: string };
            listener({ id, url });
          },
        };
        subscribers.push(subscriber);
        agent.addSubscriber(subscriber);
      },
      end: (reason) => finish(reason),
    };
    const onAbort = (): void => {
      finish("cancelled");
      realtime.cancelDelegations();
    };
    const maxTimer = setTimeout(() => finish("time limit"), maxDurationMs);
    let started = false;
    try {
      await realtime.start();
      started = true;
      if (options.openDelayMs) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, options.openDelayMs));
      }
      await room.open(call);
      if (connected === 0) armIdle();
      context.signal.addEventListener("abort", onAbort, { once: true });
      if (context.signal.aborted) onAbort();
      context.emit({ type: "foundry.voice.call.open", data: { tools: realtime.exposedTools.map((tool) => tool.name) } });
      const endedBecause = await ended;
      context.emit({ type: "foundry.voice.call.ended", data: { endedBecause } });
      return {
        endedBecause, durationMs: Date.now() - startedAt, turns, updatesSpoken,
        ...(eventDelivery ? { eventsTold: eventDelivery.told } : {}),
      } satisfies VoiceCallResult;
    } finally {
      clearTimeout(maxTimer);
      if (idleTimer) clearTimeout(idleTimer);
      if (retry) clearTimeout(retry);
      callEnded = true;
      for (const subscriber of subscribers) agent.removeSubscriber(subscriber);
      await stopListening();
      // Events never attempted go to the late-chat policy, or stay pending.
      await eventDelivery?.finish();
      // Updates nobody heard stay in the conversation for the next turn.
      if (queue.length > 0) save([fromAgent(rendered(queue.splice(0)))]);
      try { await room.close(); } catch { /* the call is over either way */ }
      if (started) await realtime.stop().catch(() => undefined);
      // What the caller asked for is finished though they hung up, unless the run is cancelled.
      await realtime.settled();
      await eventDelivery?.settled();
      context.signal.removeEventListener("abort", onAbort);
    }
  };
  return Object.assign(run, { [FOUNDRY_SPOKEN_RUN]: true as const });
}

/** An event as its sender wrote it, without Foundry's delivery bookkeeping. */
function senderEvent(event: AgentEvent): AgentEvent {
  if (!event.metadata || !("foundry_delivery" in event.metadata)) return event;
  const { foundry_delivery: _delivery, ...metadata } = event.metadata;
  return { ...event, ...(Object.keys(metadata).length ? { metadata } : { metadata: undefined }) };
}

// ── A WebSocket room ─────────────────────────────────────────────────────────

/** Sent by the caller's page: typed text, or "stop talking". Audio is binary PCM16. */
export type VoiceRoomClientMessage =
  | { readonly t: "say"; readonly text: string }
  | { readonly t: "barge_in" };

/** Sent to the caller's page. Audio is binary PCM16 at the room's sample rate. */
export type VoiceRoomServerMessage =
  | { readonly t: "ready"; readonly sessionId: string; readonly agent: string; readonly model: string; readonly tools: ReadonlyArray<string> }
  | { readonly t: "utterance"; readonly text: string }
  | { readonly t: "speech"; readonly turnId: number; readonly text: string }
  | { readonly t: "speech_end"; readonly turnId: number }
  | { readonly t: "tool"; readonly name: string; readonly phase: "start" | "done" | "error" }
  /** The agent opened a terminal: show it, or its link. */
  | { readonly t: "terminal"; readonly id: string; readonly url: string }
  | { readonly t: "state"; readonly state: "listening" | "thinking" | "speaking" }
  | { readonly t: "clear" }
  | { readonly t: "error"; readonly message: string };

export interface WebSocketRoomOptions {
  readonly port: number;
  /** Default 127.0.0.1. Put the room behind your own proxy to reach it from elsewhere. */
  readonly host?: string;
  /** Default "/call". */
  readonly path?: string;
  /** A caller connects with `?token=…`; anything else is refused. */
  readonly token: string;
  /** PCM16 mono sample rate on the wire. Default 16000. */
  readonly sampleRate?: number;
  /** Shown to the caller's page in the ready message. */
  readonly agentName?: string;
  readonly model?: string;
}

function resample(pcm: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return pcm;
  const output = new Int16Array(Math.floor((pcm.length * to) / from));
  const ratio = from / to;
  for (let index = 0; index < output.length; index++) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, pcm.length - 1);
    const fraction = position - left;
    output[index] = (pcm[left]! * (1 - fraction) + pcm[right]! * fraction) | 0;
  }
  return output;
}

function bytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * A call room a browser joins over one WebSocket: binary PCM16 both ways,
 * plus small JSON messages for captions, state and typed text. One caller at
 * a time; a new connection replaces the old. `GET /health` reports whether
 * someone is connected.
 */
export function webSocketRoom(options: WebSocketRoomOptions): FoundryVoiceRoom {
  const sampleRate = options.sampleRate ?? 16_000;
  const path = options.path ?? "/call";
  let server: ReturnType<typeof createServer> | undefined;
  let sockets: WebSocketServer | undefined;
  let caller: WebSocket | null = null;
  return {
    async open(call) {
      const { realtime } = call;
      const send = (message: VoiceRoomServerMessage): void => {
        if (caller?.readyState === 1) caller.send(JSON.stringify(message));
      };
      let turnId = 0;
      let turnOpen = false;
      realtime.on("user_said", (text) => send({ t: "utterance", text }));
      realtime.on("agent_delta", (text) => {
        if (!turnOpen) {
          turnOpen = true;
          turnId++;
        }
        send({ t: "speech", turnId, text });
      });
      realtime.on("agent_said", () => {
        if (!turnOpen) return;
        turnOpen = false;
        send({ t: "speech_end", turnId });
      });
      realtime.on("tool_started", (name) => send({ t: "tool", name, phase: "start" }));
      realtime.on("tool_finished", (name) => send({ t: "tool", name, phase: "done" }));
      call.onTerminalOpened(({ id, url }) => send({ t: "terminal", id, url }));
      realtime.on("error", (error) => send({ t: "error", message: error.message }));
      realtime.adapter.on("audio", (pcm, format) => {
        if (caller?.readyState !== 1) return;
        const out = resample(pcm, format.sampleRate, sampleRate);
        caller.send(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer, { binary: true });
      });
      realtime.adapter.on("interrupted", () => { turnOpen = false; send({ t: "clear" }); });
      // A provider that listens while it speaks can tell that the caller has
      // finished after it began to answer.
      let speaking = false;
      realtime.adapter.on("user_speech_stopped", () => { if (!speaking) send({ t: "state", state: "thinking" }); });
      realtime.adapter.on("agent_speech_started", () => { speaking = true; send({ t: "state", state: "speaking" }); });
      realtime.adapter.on("agent_speech_stopped", () => { speaking = false; send({ t: "state", state: "listening" }); });

      server = createServer((request, response) => {
        if (new URL(request.url ?? "/", "http://localhost").pathname !== "/health") {
          response.writeHead(404).end("not found");
          return;
        }
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify({ ok: true, connected: Boolean(caller) }));
      });
      sockets = new WebSocketServer({ server, path });
      sockets.on("connection", (socket, request) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        if (url.searchParams.get("token") !== options.token) {
          socket.close(4403, "invalid room token");
          return;
        }
        const replaced = caller;
        caller = socket;
        if (replaced) {
          replaced.close(4400, "replaced by another caller");
          call.left();
        }
        call.joined();
        send({
          t: "ready",
          sessionId: call.runId,
          agent: options.agentName ?? "agent",
          model: options.model ?? "",
          tools: realtime.exposedTools.map((tool) => tool.name),
        });
        send({ t: "state", state: "listening" });
        socket.on("message", (data, isBinary) => {
          if (isBinary) {
            const chunk = bytes(data);
            const pcm = new Int16Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength));
            realtime.sendAudio(resample(pcm, sampleRate, realtime.adapter.inputFormat.sampleRate));
            return;
          }
          let message: VoiceRoomClientMessage;
          try {
            message = JSON.parse(data.toString()) as VoiceRoomClientMessage;
          } catch {
            send({ t: "error", message: "Ignored a message that was not JSON." });
            return;
          }
          if (message.t === "say" && message.text.trim()) {
            const text = message.text.trim();
            send({ t: "utterance", text });
            call.say(text);
          } else if (message.t === "barge_in") {
            realtime.adapter.interrupt();
          }
        });
        const detach = (): void => {
          if (caller !== socket) return;
          caller = null;
          call.left();
        };
        socket.on("close", detach);
        socket.on("error", detach);
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        server!.once("error", rejectListen);
        server!.listen(options.port, options.host ?? "127.0.0.1", () => resolveListen());
      });
      call.emit({ type: "foundry.voice.room.ready", data: { port: options.port, path } });
    },
    async close() {
      caller?.close(1001, "call ended");
      caller = null;
      sockets?.close();
      if (server?.listening) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
    },
  };
}
