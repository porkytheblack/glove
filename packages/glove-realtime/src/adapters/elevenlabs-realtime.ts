// ─────────────────────────────────────────────────────────────────────────────
// ElevenLabs Realtime (eleven_realtime_v1_mini / _max) over WebSocket.
//
// ElevenLabs' Realtime API speaks OpenAI's GA Realtime wire protocol: the same
// client and server events on wss://api.elevenlabs.io/v1/convai/realtime. So
// this adapter IS the OpenAI Realtime adapter, with the four things ElevenLabs
// does differently:
//
//   - AUTH. An API key never rides the socket. It mints a short-lived client
//     secret (POST /v1/convai/realtime/client_secrets, `xi-api-key`), and the
//     secret is what the handshake carries. The session sent with the mint is
//     the authoritative initial session for that secret, so instructions and
//     tools go into it; the same session then follows as `session.update`.
//   - SESSION SHAPE. The model is a session field, not a URL parameter. Audio
//     is PCM16 at 24 kHz only. Transcription takes a language, not a model.
//     Tools carry `response_timeout_secs`. There is no noise reduction.
//   - WHAT IS DOCUMENTED. ElevenLabs documents the voice conversation: audio
//     in and out, turn detection, transcripts, function tools in the session.
//     It does not document deleting or truncating conversation items,
//     out-of-band responses, text output or image input. The capabilities
//     below claim only the documented part; `conversationEditing` turns the
//     OpenAI item-editing behaviour on for a workspace where it is known to
//     work.
//   - SESSION LENGTH. A session ends after `max_duration_seconds` (600 unless
//     set) with close code 1000. RealtimeSession treats that as a drop and
//     reconnects from the store.
//
// https://elevenlabs.io/docs/eleven-agents/guides/openai-realtime-compatibility
// ─────────────────────────────────────────────────────────────────────────────

import { toObjectRootJsonSchema } from "glove-core";
import type { RealtimeAudioFormat, RealtimeCapabilities, RealtimeSessionSpec } from "../types";
import type { WebSocketLike } from "../wire";
import { OpenAIRealtimeAdapter, type OpenAIRealtimeConfig } from "./openai-realtime";

/** Model-judged or threshold-driven end of turn. Field names are OpenAI's. */
export interface ElevenLabsTurnDetection {
  /** Default `semantic_vad`. */
  type?: "semantic_vad" | "server_vad";
  /** `semantic_vad`: how quickly the model takes the floor. Default `medium`. */
  eagerness?: "low" | "medium" | "high";
  create_response?: boolean;
  /** `false`: the agent always finishes its sentence; barge-in is off. */
  interrupt_response?: boolean;
  threshold?: number;
  prefix_padding_ms?: number;
  silence_duration_ms?: number;
  /** Seconds of silence before the agent speaks again. -1 (the default) never. */
  turn_timeout?: number;
}

export type ElevenLabsRealtimeModel = "eleven_realtime_v1_mini" | "eleven_realtime_v1_max" | (string & {});

export interface ElevenLabsRealtimeConfig {
  /**
   * The ElevenLabs API key. Server only: the adapter mints a client secret
   * from it for each session and never sends the key over the socket.
   */
  getToken?: () => Promise<string> | string;
  /**
   * Supply the client secret yourself, in a browser or wherever the API key
   * must not be. It is called once per session with the session the adapter
   * would have minted with; pass that to your server's mint so the secret
   * carries the agent's instructions and tools. Wins over `getToken`.
   */
  getClientSecret?: (session: Record<string, unknown>) => Promise<string> | string;
  /** Default "eleven_realtime_v1_mini". "eleven_realtime_v1_max" reasons before it answers. */
  model?: ElevenLabsRealtimeModel;
  /** Fallback voice when the session spec names none. Unset: ElevenLabs' default voice. */
  voice?: string;
  /** Language code of the conversation ("en", "es", "pt-br"): transcription, speech and reply. Default en. */
  language?: string;
  /** Default semantic VAD at the provider's eagerness. */
  turnDetection?: ElevenLabsTurnDetection;
  /** `bursty`: audio is streamed ahead of wall time (a file, a test), so turns are judged on the audio clock. */
  pacing?: "realtime" | "bursty";
  temperature?: number;
  /** Seconds before ElevenLabs ends the session (close code 1000). Provider default 600. */
  maxDurationSeconds?: number;
  maxResponseOutputTokens?: number | "inf";
  /**
   * Seconds ElevenLabs waits for a tool's result before the call times out:
   * 1 to 120, or -1 to wait indefinitely. Provider default 20. Raise it when
   * tools wait on a person (`requiresPermission`).
   */
  toolResponseTimeoutSecs?: number;
  /** The provider's own window management, passed through as given. */
  truncation?: string | Record<string, unknown>;
  /**
   * Edit the conversation the way OpenAI Realtime allows: delete the previous
   * keyed injection, compact in place, truncate an interrupted reply to what
   * was heard. ElevenLabs does not document these events. Default false: keyed
   * injections append, compaction is left to the provider, and interruption
   * is the provider's own.
   */
  conversationEditing?: boolean;
  /** Lifetime of the minted client secret, in seconds. Default 600, as in ElevenLabs' examples. */
  clientSecretTtlSeconds?: number;
  /** Default wss://api.elevenlabs.io/v1/convai/realtime. */
  url?: string;
  /** REST base for the mint. Default https://api.elevenlabs.io (regional: api.us.elevenlabs.io, api.eu.residency.elevenlabs.io…). */
  apiUrl?: string;
  connectTimeoutMs?: number;
  socketFactory?: (url: string, protocols: string[]) => WebSocketLike;
  /** Replace `fetch` for the mint (tests, proxies). */
  fetch?: typeof fetch;
}

const PCM24: RealtimeAudioFormat = { sampleRate: 24_000, channels: 1, encoding: "pcm_s16le" };

export class ElevenLabsRealtimeAdapter extends OpenAIRealtimeAdapter {
  override readonly provider: string = "elevenlabs";
  protected override readonly label: string = "ElevenLabs Realtime";
  override readonly inputFormat = PCM24;
  override readonly outputFormat = PCM24;
  override readonly capabilities: RealtimeCapabilities;

  private readonly eleven: ElevenLabsRealtimeConfig;

  constructor(cfg: ElevenLabsRealtimeConfig) {
    const base: OpenAIRealtimeConfig = {
      // Never used: endpoint() below resolves the credential.
      getToken: () => "",
      model: cfg.model ?? "eleven_realtime_v1_mini",
      ...(cfg.voice !== undefined ? { voice: cfg.voice } : {}),
      // The base reads create_response / interrupt_response to schedule replies.
      ...(cfg.turnDetection ? { turnDetection: { type: "semantic_vad", ...cfg.turnDetection } as OpenAIRealtimeConfig["turnDetection"] } : {}),
      ...(cfg.connectTimeoutMs !== undefined ? { connectTimeoutMs: cfg.connectTimeoutMs } : {}),
      ...(cfg.socketFactory ? { socketFactory: cfg.socketFactory } : {}),
    };
    super(base);
    if (!cfg.getToken && !cfg.getClientSecret) {
      throw new Error("ElevenLabsRealtimeAdapter needs getToken (an API key, server only) or getClientSecret.");
    }
    this.eleven = cfg;
    const editing = cfg.conversationEditing === true;
    this.capabilities = {
      input: ["audio", "text"],
      output: ["audio"],
      tools: { update: "live", nonBlocking: false, cancellation: false },
      instructions: { update: "replace" },
      context: { silentInjection: true, supersede: editing, historySeed: true },
      compaction: { native: true, apply: editing ? "in_place" : "none", summarize: false },
      resumption: false,
      transcripts: "turns",
      speechLifecycle: "provider",
    };
  }

  protected override async endpoint(spec: RealtimeSessionSpec): Promise<{ url: string; protocols: string[] }> {
    const session = this.sessionPayload(spec, true);
    const secret = this.eleven.getClientSecret
      ? await this.eleven.getClientSecret(session)
      : await this.mint(session);
    if (!secret) throw new Error("ElevenLabs Realtime: no client secret to connect with");
    // No ?model=: the model is part of the session the secret was minted with.
    const url = (this.eleven.url ?? "wss://api.elevenlabs.io/v1/convai/realtime").replace(/\/$/, "");
    return { url, protocols: ["realtime", `openai-insecure-api-key.${secret}`] };
  }

  private async mint(session: Record<string, unknown>): Promise<string> {
    if (typeof window !== "undefined") {
      throw new Error(
        "ElevenLabsRealtimeAdapter mints its client secret with your API key, which must stay on a server: " +
          "in a browser pass getClientSecret and mint on your server.",
      );
    }
    const key = await this.eleven.getToken!();
    const base = (this.eleven.apiUrl ?? "https://api.elevenlabs.io").replace(/\/$/, "");
    const request = this.eleven.fetch ?? fetch;
    const response = await request(`${base}/v1/convai/realtime/client_secrets`, {
      method: "POST",
      // `Authorization: Bearer` is refused here with a 401.
      headers: { "xi-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        session,
        expires_after: { anchor: "created_at", seconds: this.eleven.clientSecretTtlSeconds ?? 600 },
      }),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new Error(`ElevenLabs Realtime refused to mint a client secret (${response.status})${detail ? `: ${detail}` : ""}`);
    }
    const body = (await response.json()) as { value?: unknown };
    if (typeof body.value !== "string" || !body.value) {
      throw new Error("ElevenLabs Realtime minted no client secret: the response has no `value`");
    }
    return body.value;
  }

  protected override closeHint(code?: number): string | undefined {
    if (code === 4001) return "ElevenLabs rejected the client secret: it expired, or it is not the minted `value`";
    if (code === 4003) return "Realtime models are not enabled for this ElevenLabs workspace";
    return undefined;
  }

  /** The GA session shape, restricted to the fields ElevenLabs accepts. */
  protected override sessionPayload(spec: RealtimeSessionSpec, full: boolean): Record<string, unknown> {
    // `eleven` is unset while the base constructor runs; nothing calls this then.
    const cfg = this.eleven;
    const session: Record<string, unknown> = { type: "realtime" };
    if (spec.instructions !== undefined) session.instructions = spec.instructions;
    if (spec.tools !== undefined) {
      session.tools = spec.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: toObjectRootJsonSchema(tool.parameters),
        ...(cfg.toolResponseTimeoutSecs !== undefined ? { response_timeout_secs: cfg.toolResponseTimeoutSecs } : {}),
      }));
      session.tool_choice = "auto";
    }
    if (!full) return session;

    session.model = this.model;
    session.output_modalities = ["audio"];
    if (cfg.temperature !== undefined) session.temperature = cfg.temperature;
    if (cfg.maxDurationSeconds !== undefined) session.max_duration_seconds = cfg.maxDurationSeconds;
    if (cfg.maxResponseOutputTokens !== undefined) session.max_response_output_tokens = cfg.maxResponseOutputTokens;
    if (cfg.truncation !== undefined) session.truncation = cfg.truncation;
    const input: Record<string, unknown> = {
      format: { type: "audio/pcm", rate: PCM24.sampleRate },
      turn_detection: { type: "semantic_vad", ...cfg.turnDetection },
    };
    if (cfg.language) input.transcription = { language: cfg.language };
    if (cfg.pacing) input.pacing = cfg.pacing;
    const output: Record<string, unknown> = { format: { type: "audio/pcm" } };
    const voice = spec.voice ?? cfg.voice;
    if (voice) output.voice = voice;
    session.audio = { input, output };
    return session;
  }

  /**
   * ElevenLabs cancels the reply itself when the user starts speaking
   * (`interrupt_response`), so a barge-in sends nothing. A host interrupt
   * cancels the reply in flight. Truncating it to what was heard is item
   * editing, and stays off unless `conversationEditing` is set.
   */
  protected override cancelOutput(cause: "barge_in" | "interrupt"): void {
    if (cause === "interrupt" && (this.responseInFlight || this.speaking)) this.send({ type: "response.cancel" });
    if (this.eleven.conversationEditing) this.truncateToHeard();
  }
}
