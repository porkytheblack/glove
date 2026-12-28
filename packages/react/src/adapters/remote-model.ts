import type {
  ModelAdapter,
  Message,
  PromptRequest,
  ModelPromptResult,
  NotifySubscribersFunction,
  Tool,
} from "glove-core/core";
import { getToolJsonSchema } from "glove-core/core";

// ─── Public types ────────────────────────────────────────────────────────────

/** Serialized tool definition safe for JSON transport */
export interface SerializedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** What the user's backend receives */
export interface RemotePromptRequest {
  systemPrompt: string;
  messages: Message[];
  tools?: SerializedTool[];
}

/** What the user's backend returns (sync mode) */
export interface RemotePromptResponse {
  message: Message;
  tokens_in: number;
  tokens_out: number;
  /** Prompt-cache write tokens, if the backend reports them (for billing). */
  cache_creation_input_tokens?: number;
  /** Prompt-cache read tokens, if the backend reports them (for billing). */
  cache_read_input_tokens?: number;
  /**
   * Why the reply ended, as the provider said it (`end_turn`, `length`,
   * `refusal`, …). Without it the agent can't tell a reply that was cut off
   * or declined from a finished one.
   */
  stop_reason?: string;
}

/** Streaming events from the user's backend */
export type RemoteStreamEvent =
  /** `reasoning` marks what the model thinks, where the backend includes that in the text. */
  | { type: "text_delta"; text: string; reasoning?: boolean }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | {
      type: "done";
      message: Message;
      tokens_in: number;
      tokens_out: number;
      /** Prompt-cache write tokens, if reported (for billing). */
      cache_creation_input_tokens?: number;
      /** Prompt-cache read tokens, if reported (for billing). */
      cache_read_input_tokens?: number;
      /** Why the reply ended, as the provider said it. See {@link RemotePromptResponse.stop_reason}. */
      stop_reason?: string;
    };

/**
 * User-provided async functions for model communication.
 *
 * At minimum, provide `prompt` (sync mode).
 * Optionally provide `promptStream` for real-time streaming (text deltas, tool calls).
 */
export interface RemoteModelActions {
  /** Sync mode — send request, get full response */
  prompt: (
    request: RemotePromptRequest,
    signal?: AbortSignal,
  ) => Promise<RemotePromptResponse>;

  /** Streaming mode — if provided, used instead of prompt */
  promptStream?: (
    request: RemotePromptRequest,
    signal?: AbortSignal,
  ) => AsyncIterable<RemoteStreamEvent>;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function serializeTools(
  tools: Array<Tool<unknown>> | undefined,
): SerializedTool[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: getToolJsonSchema(t),
  }));
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/**
 * Creates a `ModelAdapter` that delegates prompts to the user's backend.
 *
 * ```ts
 * const model = createRemoteModel("my-model", {
 *   async prompt(req, signal) {
 *     const res = await fetch("/api/chat", {
 *       method: "POST",
 *       body: JSON.stringify(req),
 *       signal,
 *     });
 *     return res.json();
 *   },
 * });
 * ```
 *
 * Tool definitions are automatically serialized to JSON Schema (Zod schemas
 * and `run` functions are stripped) before being passed to the backend.
 *
 * @param name    - Display name for the model (e.g. "gpt-4o", "my-backend")
 * @param actions - User-provided prompt/stream functions
 */
export function createRemoteModel(
  name: string,
  actions: RemoteModelActions,
): ModelAdapter {
  let systemPrompt = "";

  return {
    name,

    setSystemPrompt(sp: string) {
      systemPrompt = sp;
    },

    async prompt(
      request: PromptRequest,
      notify: NotifySubscribersFunction,
      signal?: AbortSignal,
    ): Promise<ModelPromptResult> {
      const remoteReq: RemotePromptRequest = {
        systemPrompt,
        messages: request.messages,
        tools: serializeTools(request.tools),
      };

      // ── Streaming path ───────────────────────────────────────────────────

      if (actions.promptStream) {
        let finalMessage: Message | null = null;
        let tokensIn = 0;
        let tokensOut = 0;
        let cacheCreate: number | undefined;
        let cacheRead: number | undefined;
        let stopReason: string | undefined;

        for await (const event of actions.promptStream(remoteReq, signal)) {
          switch (event.type) {
            case "text_delta":
              await notify("text_delta", { text: event.text, ...(event.reasoning ? { reasoning: true } : {}) });
              break;
            case "tool_use":
              await notify("tool_use", {
                id: event.id,
                name: event.name,
                input: event.input,
              });
              break;
            case "done":
              finalMessage = event.message;
              tokensIn = event.tokens_in;
              tokensOut = event.tokens_out;
              cacheCreate = event.cache_creation_input_tokens;
              cacheRead = event.cache_read_input_tokens;
              stopReason = event.stop_reason;
              break;
          }
        }

        if (!finalMessage) {
          throw new Error(
            "Remote model stream ended without a 'done' event",
          );
        }

        await notify("model_response_complete", {
          text: finalMessage.text,
          tool_calls: finalMessage.tool_calls,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
          ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
          ...(stopReason && { stop_reason: stopReason }),
        });

        return {
          messages: [finalMessage],
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
          ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
          ...(stopReason && { stop_reason: stopReason }),
        };
      }

      // ── Sync path ────────────────────────────────────────────────────────

      const result = await actions.prompt(remoteReq, signal);

      await notify("model_response", {
        text: result.message.text,
        tool_calls: result.message.tool_calls,
        tokens_in: result.tokens_in,
        tokens_out: result.tokens_out,
        ...(result.cache_creation_input_tokens != null && {
          cache_creation_input_tokens: result.cache_creation_input_tokens,
        }),
        ...(result.cache_read_input_tokens != null && {
          cache_read_input_tokens: result.cache_read_input_tokens,
        }),
        ...(result.stop_reason && { stop_reason: result.stop_reason }),
      });

      return {
        messages: [result.message],
        tokens_in: result.tokens_in,
        tokens_out: result.tokens_out,
        ...(result.cache_creation_input_tokens != null && {
          cache_creation_input_tokens: result.cache_creation_input_tokens,
        }),
        ...(result.cache_read_input_tokens != null && {
          cache_read_input_tokens: result.cache_read_input_tokens,
        }),
        ...(result.stop_reason && { stop_reason: result.stop_reason }),
      };
    },
  };
}
