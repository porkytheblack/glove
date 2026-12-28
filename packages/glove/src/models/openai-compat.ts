import { mergeUserContent } from "./merge-user-content";
import OpenAI from "openai";
import type {
  Message,
  ContentPart,
  ToolResult,
  ToolCall,
  Tool,
  PromptRequest,
  ModelPromptResult,
  ModelAdapter,
  NotifySubscribersFunction,
  PromptCacheConfig,
  ResolvedPromptCache,
} from "../core";
import { getToolJsonSchema, isOutputLimitStop, latestTurnIsPersisted, markRetriedByTransport, resolvePromptCache } from "../core";

/**
 * The OpenAI SDK retries a request that fails before its response starts
 * (connection errors, 408, 409, 429, 5xx) on its own. Errors it raises there
 * are marked, so Glove does not retry them a second time; a stream that
 * breaks later is Glove's to retry.
 */
function retriedBySdk(error: unknown): never {
  throw error instanceof OpenAI.APIError ? markRetriedByTransport(error) : error;
}


// ─── Reasoning config ─────────────────────────────────────────────────────────

/**
 * Hints how much the model should think before answering. Sent as the top-level
 * `reasoning_effort` request field — broadly supported across OpenAI-compatible
 * reasoning models (GPT-5 / o-series, GLM-4.5/4.6, MiniMax M2.5, Kimi K2, etc.).
 *
 * `"minimal"` is GPT-5-specific; the rest are widely supported but have
 * provider-specific semantics (e.g. on adaptive models like `mimo-v2.5-pro`,
 * `"low"` and `"medium"` may suppress thinking instead of bounding it).
 */
export type ReasoningEffort = "minimal" | "low" | "medium" | "high";

/**
 * Detailed reasoning options for the OpenAI-compatible adapter.
 *
 * Set `OpenAICompatAdapterConfig.reasoning = true` for sensible defaults
 * (capture reasoning into `Message.reasoning_content`, echo it back on tool
 * turns, no effort hint). Use this object for fine-grained control.
 */
export interface OpenAICompatReasoningOptions {
  /**
   * When true, wrap the model's reasoning trace in `<think>…</think>` and
   * prepend it to the visible `text` of the returned message. Defaults to
   * false — reasoning stays on `Message.reasoning_content` so renderers can
   * choose to surface it (or not).
   */
  includeInText?: boolean;

  /**
   * Echo the captured `reasoning_content` back on subsequent assistant turns
   * that produced tool_calls. Required by DeepSeek-R1, MiMo, and several other
   * reasoning models — they reject the request if the prior tool-calling turn
   * doesn't echo its reasoning. Defaults to true; providers that don't expect
   * the field ignore it.
   */
  echo?: boolean;

  /**
   * Hint how much the model should think before answering. Sent as the
   * top-level `reasoning_effort` request field. Pass through unchanged.
   */
  effort?: ReasoningEffort;

  /**
   * OpenRouter-style `reasoning` request object. Sent verbatim alongside any
   * `effort` set above. Useful when targeting OpenRouter or any provider that
   * documents the `reasoning` object on chat completions. See
   * https://openrouter.ai/docs/use-cases/reasoning-tokens for the
   * normalization OpenRouter performs across upstreams.
   */
  reasoningObject?: {
    effort?: "low" | "medium" | "high";
    max_tokens?: number;
    exclude?: boolean;
    enabled?: boolean;
  };

  /**
   * Anthropic-style `thinking` request object. Some Anthropic-compatible
   * OpenAI shims (proxies that translate to Claude over the OpenAI wire)
   * accept this directly. Sent verbatim.
   */
  thinking?: {
    type: "enabled" | "disabled";
    budget_tokens?: number;
  };

  /**
   * Arbitrary additional fields merged into the request body. Use for
   * provider-specific quirks not covered above — e.g. Qwen3 dashscope's
   * `enable_thinking: true` / `thinking_budget: 1024`. Fields here win over
   * the structured options on conflict.
   */
  extraBody?: Record<string, unknown>;
}

/**
 * Resolved reasoning configuration after normalizing the boolean shortcut.
 */
interface ResolvedReasoning {
  enabled: boolean;
  includeInText: boolean;
  echo: boolean;
  effort?: ReasoningEffort;
  reasoningObject?: OpenAICompatReasoningOptions["reasoningObject"];
  thinking?: OpenAICompatReasoningOptions["thinking"];
  extraBody?: Record<string, unknown>;
}

function resolveReasoning(
  config?: boolean | OpenAICompatReasoningOptions,
): ResolvedReasoning {
  if (config === undefined || config === false) {
    return { enabled: false, includeInText: false, echo: false };
  }
  if (config === true) {
    return { enabled: true, includeInText: false, echo: true };
  }
  return {
    enabled: true,
    includeInText: config.includeInText ?? false,
    echo: config.echo ?? true,
    ...(config.effort && { effort: config.effort }),
    ...(config.reasoningObject && { reasoningObject: config.reasoningObject }),
    ...(config.thinking && { thinking: config.thinking }),
    ...(config.extraBody && { extraBody: config.extraBody }),
  };
}

// ─── Config ───────────────────────────────────────────────────────────────────

export interface OpenAICompatAdapterConfig {
  apiKey?: string;
  model: string;
  maxTokens?: number;
  stream?: boolean;
  baseURL: string;
  /** Display name prefix, e.g. "openai", "gemini". Defaults to "openai-compat" */
  provider?: string;
  /** Request timeout in milliseconds. Useful for local LLMs that may be slow. Defaults to 10 minutes (600000). */
  timeout?: number;
  /**
   * Reasoning / thinking support for OpenAI-compatible reasoning models.
   *
   * - `undefined` / `false` (default): reasoning is ignored. Existing behavior.
   * - `true`: capture provider-emitted `reasoning_content` (DeepSeek-style) or
   *   `reasoning` (OpenRouter-style) into `Message.reasoning_content`, and
   *   echo it back on subsequent tool-calling assistant turns.
   * - object: fine-grained control. See {@link OpenAICompatReasoningOptions}.
   *
   * Works with DeepSeek-R1, Qwen3-Thinking, GLM-4.5/4.6, Kimi K2, MiniMax
   * M2.5, OpenRouter reasoning models, and any OpenAI-compatible endpoint
   * that follows the `reasoning_content` or `reasoning` field conventions.
   */
  reasoning?: boolean | OpenAICompatReasoningOptions;
  /**
   * Prompt caching.
   *
   * Most OpenAI-compatible providers (OpenAI, Gemini, DeepSeek, GLM, …) cache
   * automatically with no request-side knob — for those this adapter always
   * surfaces the provider-reported `cached_tokens` on
   * `ModelPromptResult.cache_read_input_tokens` regardless of this setting.
   *
   * When `cache` is enabled **and** the provider routes to Anthropic models via
   * OpenRouter (`provider: "openrouter"`) or the Vercel AI Gateway
   * (`provider: "vercel"`), the adapter additionally places `cache_control`
   * breakpoints on the system prompt and the latest turn — both gateways
   * forward these to Anthropic. Pass `true` for defaults or an
   * object to set the TTL. Defaults to off.
   */
  cache?: PromptCacheConfig;
}

// ─── Prompt cache helpers ──────────────────────────────────────────────────────

/**
 * Providers that forward OpenAI-style `cache_control` breakpoints upstream,
 * keyed by where the breakpoint goes:
 *
 * - `"part"` — on the last content part (OpenRouter's documented shape).
 * - `"message"` — on the message object itself (Vercel AI Gateway's
 *   documented shape for its Chat Completions endpoint).
 */
const CACHE_CONTROL_PROVIDERS: ReadonlyMap<string, "part" | "message"> = new Map([
  ["openrouter", "part"],
  ["vercel", "message"],
]);

/**
 * Place OpenAI-style `cache_control` breakpoints on the system message and the
 * latest turn. Only used for providers that forward them to a caching upstream
 * (OpenRouter / Vercel AI Gateway → Anthropic). Other providers cache
 * automatically and ignore the field, so we don't risk a 400 by only emitting
 * it for known-good providers.
 *
 * Pass `latestTurn: false` when the latest user turn carries transient runtime
 * context (see `latestTurnIsPersisted`): a breakpoint there caches a prefix no
 * later request repeats, so it would only pay the cache-write premium.
 */
export function applyOpenAICacheControl(
  messages: Array<OpenAIMessage>,
  cache: ResolvedPromptCache,
  provider: string,
  latestTurn: boolean = true,
): Array<OpenAIMessage> {
  const placement = CACHE_CONTROL_PROVIDERS.get(provider);
  if (!cache.enabled || !placement) return messages;

  const cache_control = { type: "ephemeral" as const, ttl: cache.ttl };

  const withBreakpoint = (msg: OpenAIMessage): OpenAIMessage => {
    const content = (msg as { content?: unknown }).content;
    const empty =
      (typeof content === "string" && content.length === 0) ||
      (Array.isArray(content) && content.length === 0);
    if (empty || (typeof content !== "string" && !Array.isArray(content))) return msg;
    if (placement === "message") {
      return { ...msg, cache_control } as unknown as OpenAIMessage;
    }
    if (typeof content === "string") {
      return {
        ...msg,
        content: [{ type: "text", text: content, cache_control }],
      } as unknown as OpenAIMessage;
    }
    const parts = [...(content as unknown[])] as Array<Record<string, unknown>>;
    parts[parts.length - 1] = { ...parts[parts.length - 1], cache_control };
    return { ...msg, content: parts } as unknown as OpenAIMessage;
  };

  const out = [...messages];

  // System prefix — caches the (typically large) static instruction block.
  const sysIdx = out.findIndex((m) => m.role === "system");
  if (sysIdx >= 0) out[sysIdx] = withBreakpoint(out[sysIdx]);

  // Latest turn — only user/system content blocks carry cache_control safely;
  // `tool` and `assistant` messages are left untouched.
  const lastIdx = out.length - 1;
  if (latestTurn && lastIdx >= 0 && lastIdx !== sysIdx && out[lastIdx].role === "user") {
    out[lastIdx] = withBreakpoint(out[lastIdx]);
  }

  return out;
}

/** Pull the provider-reported cached prompt-token count from a usage object. */
function readCachedTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const details = (usage as { prompt_tokens_details?: unknown })
    .prompt_tokens_details;
  if (!details || typeof details !== "object") return undefined;
  const cached = (details as { cached_tokens?: unknown }).cached_tokens;
  return typeof cached === "number" ? cached : undefined;
}

// ─── Format conversion: Glove → OpenAI ──────────────────────────────────────

type OpenAIMessage = OpenAI.Chat.ChatCompletionMessageParam & {
  reasoning_content?: string;
  extra_content?: Record<string, unknown>;
};
type OpenAITool = OpenAI.Chat.ChatCompletionTool;
type OpenAIToolCall = OpenAI.Chat.ChatCompletionMessageToolCall & {
  extra_content?: Record<string, unknown>;
};

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function providerExtraContent(
  options: Message["provider_options"] | ToolCall["provider_options"],
  provider: string,
): Record<string, unknown> | undefined {
  return recordValue(options?.[provider]?.extra_content);
}

function providerOptions(
  provider: string,
  extraContent: unknown,
): Message["provider_options"] | undefined {
  const value = recordValue(extraContent);
  return value ? { [provider]: { extra_content: value } } : undefined;
}

function formatTools(tools: Array<Tool<unknown>>): Array<OpenAITool> {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: getToolJsonSchema(tool, { objectRoot: true }),
    },
  }));
}

function formatToolResultContent(tr: ToolResult): string {
  // Only send data/status/message to the model — renderData is client-only
  const { data, status, message } = tr.result;
  if (status === "error") {
    const detail = data ? (typeof data === "string" ? data : JSON.stringify(data)) : "";
    return `Error: ${message ?? "Unknown error"}\n${detail}`.trim();
  }
  return typeof data === "string" ? data : JSON.stringify(data);
}

function safeJsonParse(str: string): unknown {
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}

function formatContentParts(
  parts: ContentPart[],
  provider: string,
): OpenAI.Chat.ChatCompletionContentPart[] {
  type OpenRouterVideoPart = {
    type: "video_url";
    video_url: { url: string };
  };
  const result: Array<OpenAI.Chat.ChatCompletionContentPart | OpenRouterVideoPart> = [];
  for (const part of parts) {
    switch (part.type) {
      case "text":
        if (part.text) result.push({ type: "text", text: part.text });
        break;
      case "image":
        if (part.source) {
          const url =
            part.source.type === "url"
              ? part.source.url!
              : `data:${part.source.media_type};base64,${part.source.data}`;
          result.push({ type: "image_url", image_url: { url } });
        }
        break;
      case "video":
        if (part.source) {
          const url =
            part.source.type === "url"
              ? part.source.url!
              : `data:${part.source.media_type};base64,${part.source.data}`;
          if (provider === "openrouter") {
            // OpenRouter's multimodal chat format distinguishes video from
            // images. The OpenAI SDK does not declare this extension yet.
            result.push({ type: "video_url", video_url: { url } });
          } else {
            // Preserve the pre-existing compatibility behavior for generic
            // OpenAI-compatible endpoints whose video conventions vary.
            result.push({ type: "image_url", image_url: { url } });
          }
        }
        break;
      case "document":
        result.push({
          type: "text",
          text: `[Document attachment: ${part.source?.media_type ?? "document"}]`,
        });
        break;
    }
  }
  return result as OpenAI.Chat.ChatCompletionContentPart[];
}

function formatMessage(
  msg: Message,
  echoReasoning: boolean,
  provider: string,
): OpenAIMessage[] {
  const role: "user" | "assistant" =
    msg.sender === "agent" ? "assistant" : "user";

  if (role === "user" && msg.tool_results?.length) {
    return msg.tool_results.map((tr) => ({
      role: "tool" as const,
      tool_call_id: tr.call_id ?? "_unknown",
      content: formatToolResultContent(tr),
    }));
  }

  if (role === "assistant" && msg.tool_calls?.length) {
    // Some reasoning providers (DeepSeek-R1, MiMo) reject multi-turn requests
    // where a tool-calling assistant turn doesn't echo its reasoning back.
    // Providers that don't expect the field ignore it, so when echo is on we
    // include it for any assistant turn that has one.
    const out: OpenAIMessage = {
      role: "assistant" as const,
      content: msg.text || null,
      tool_calls: msg.tool_calls.map((tc) => {
        const extraContent = provider
          ? providerExtraContent(tc.provider_options, provider)
          : undefined;
        return {
          id: tc.id ?? `call_${crypto.randomUUID()}`,
          type: "function" as const,
          function: {
            name: tc.tool_name,
            arguments:
              typeof tc.input_args === "string"
                ? tc.input_args
                : JSON.stringify(tc.input_args ?? {}),
          },
          ...(extraContent ? { extra_content: extraContent } : {}),
        } as OpenAIToolCall;
      }),
    };
    const extraContent = provider
      ? providerExtraContent(msg.provider_options, provider)
      : undefined;
    if (extraContent) out.extra_content = extraContent;
    if (echoReasoning && msg.reasoning_content) {
      out.reasoning_content = msg.reasoning_content;
    }
    return [out];
  }

  if (role === "assistant") {
    const extraContent = provider
      ? providerExtraContent(msg.provider_options, provider)
      : undefined;
    if ((echoReasoning && msg.reasoning_content) || extraContent) return [{
      role: "assistant" as const,
      content: msg.text,
      ...(echoReasoning && msg.reasoning_content
        ? { reasoning_content: msg.reasoning_content }
        : {}),
      ...(extraContent ? { extra_content: extraContent } : {}),
    }];
  }

  if (msg.content?.length && role === "user") {
    return [{ role: "user" as const, content: formatContentParts(msg.content, provider) }];
  }

  return [{ role, content: msg.text }];
}

export function formatMessages(
  messages: Array<Message>,
  echoReasoning: boolean = false,
  provider: string = "openai-compat",
): OpenAIMessage[] {
  const flat: OpenAIMessage[] = [];
  for (const msg of messages) {
    flat.push(...formatMessage(msg, echoReasoning, provider));
  }

  const merged: OpenAIMessage[] = [];
  for (const msg of flat) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === "user" && msg.role === "user") {
      prev.content = mergeUserContent(prev.content, msg.content);
    } else {
      merged.push(msg);
    }
  }

  const seenToolCallIds = new Set<string>();
  const deduped: OpenAIMessage[] = [];
  for (const msg of merged) {
    if (msg.role === "tool") {
      const toolMsg = msg as OpenAI.Chat.ChatCompletionToolMessageParam;
      if (seenToolCallIds.has(toolMsg.tool_call_id)) continue;
      seenToolCallIds.add(toolMsg.tool_call_id);
    }
    deduped.push(msg);
  }

  const repaired: OpenAIMessage[] = [];
  for (let i = 0; i < deduped.length; i++) {
    repaired.push(deduped[i]);
    const msg = deduped[i];

    if (msg.role !== "assistant") continue;
    const assistantMsg =
      msg as OpenAI.Chat.ChatCompletionAssistantMessageParam;
    if (!assistantMsg.tool_calls?.length) continue;

    const expectedIds = new Set(
      (assistantMsg.tool_calls as OpenAI.Chat.ChatCompletionMessageToolCall[]).map(
        (tc) => tc.id,
      ),
    );

    const foundIds = new Set<string>();
    let j = i + 1;
    while (j < deduped.length && deduped[j].role === "tool") {
      const toolMsg =
        deduped[j] as OpenAI.Chat.ChatCompletionToolMessageParam;
      foundIds.add(toolMsg.tool_call_id);
      j++;
    }

    for (const id of expectedIds) {
      if (!foundIds.has(id)) {
        repaired.push({
          role: "tool" as const,
          tool_call_id: id,
          content: "No result available",
        });
      }
    }
  }

  return repaired;
}

// ─── Parse OpenAI response → Glove Message ──────────────────────────────────

/**
 * Read the reasoning trace from a response message. Providers expose it under
 * two field names today: `reasoning_content` (DeepSeek / MiMo / Qwen / GLM /
 * Kimi / MiniMax convention) and `reasoning` (OpenRouter's normalized field).
 * Some upstreams emit both; we prefer `reasoning_content` and fall back.
 */
function readReasoningFromMessage(msg: unknown): string | undefined {
  if (!msg || typeof msg !== "object") return undefined;
  const m = msg as Record<string, unknown>;
  const rc = m.reasoning_content;
  if (typeof rc === "string" && rc.length > 0) return rc;
  const r = m.reasoning;
  if (typeof r === "string" && r.length > 0) return r;
  return undefined;
}

/**
 * Read the reasoning chunk from a streaming delta. Same dual-field handling as
 * {@link readReasoningFromMessage}.
 */
function readReasoningFromDelta(delta: unknown): string | undefined {
  if (!delta || typeof delta !== "object") return undefined;
  const d = delta as Record<string, unknown>;
  const rc = d.reasoning_content;
  if (typeof rc === "string" && rc.length > 0) return rc;
  const r = d.reasoning;
  if (typeof r === "string" && r.length > 0) return r;
  return undefined;
}

function parseResponse(
  choice: OpenAI.Chat.ChatCompletion.Choice,
  reasoning: ResolvedReasoning,
  provider: string,
): Message {
  const msg = choice.message;
  const toolCalls: ToolCall[] = [];

  let text = msg.content ?? "";
  const reasoningText = reasoning.enabled
    ? readReasoningFromMessage(msg)
    : undefined;
  if (reasoning.includeInText && reasoningText) {
    text = `<think>${reasoningText}</think>${text ? "\n" + text : ""}`;
  }

  if (msg.tool_calls?.length) {
    for (const tc of msg.tool_calls) {
      if (tc.type !== "function") continue;
      const extraContent = recordValue((tc as OpenAIToolCall).extra_content);
      toolCalls.push({
        tool_name: tc.function.name,
        input_args: safeJsonParse(tc.function.arguments),
        id: tc.id,
        ...(extraContent
          ? { provider_options: providerOptions(provider, extraContent) }
          : {}),
      });
    }
  }

  const extraContent = recordValue((msg as OpenAIMessage).extra_content);

  return {
    sender: "agent",
    text,
    ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
    ...(reasoningText && { reasoning_content: reasoningText }),
    ...(extraContent
      ? { provider_options: providerOptions(provider, extraContent) }
      : {}),
  };
}

// ─── Adapter ─────────────────────────────────────────────────────────────────

export class OpenAICompatAdapter implements ModelAdapter {
  name: string;
  private client: OpenAI;
  private model: string;
  private maxTokens: number;
  private systemPrompt?: string;
  private useStreaming: boolean;
  private timeout: number;
  private reasoning: ResolvedReasoning;
  private provider: string;
  private cache: ResolvedPromptCache;

  constructor(config: OpenAICompatAdapterConfig) {
    const provider = config.provider ?? "openai-compat";
    this.provider = provider;
    this.name = `${provider}:${config.model}`;
    this.model = config.model;
    this.maxTokens = config.maxTokens ?? 4096;
    this.useStreaming = config.stream ?? false;
    this.timeout = config.timeout ?? 600000;
    this.reasoning = resolveReasoning(config.reasoning);
    this.cache = resolvePromptCache(config.cache);
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: this.timeout,
    });
  }

  setSystemPrompt(systemPrompt: string) {
    this.systemPrompt = systemPrompt;
  }

  async prompt(
    request: PromptRequest,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    let messages: OpenAIMessage[] = [];
    if (this.systemPrompt) {
      messages.push({ role: "system", content: this.systemPrompt });
    }
    messages.push(...formatMessages(request.messages, this.reasoning.echo, this.provider));
    messages = applyOpenAICacheControl(messages, this.cache, this.provider, latestTurnIsPersisted(request.messages));

    const tools =
      request.tools?.length ? formatTools(request.tools) : undefined;

    const baseParams: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      model: this.model,
      max_tokens: this.maxTokens,
      messages,
      ...(tools && { tools }),
    };
    const params = this.applyReasoningParams(baseParams);

    if (this.useStreaming) {
      return this.promptStreaming(params, notify, signal);
    }

    return this.promptSync(params, notify, signal);
  }

  /**
   * Merge reasoning request-side knobs into the create params. Splitting this
   * out keeps `prompt()` readable and makes it easy to test the resulting
   * request shape for each provider.
   */
  private applyReasoningParams(
    params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
  ): OpenAI.Chat.ChatCompletionCreateParamsNonStreaming {
    const r = this.reasoning;
    if (!r.enabled) return params;
    const out: Record<string, unknown> = { ...params };
    if (r.effort) out.reasoning_effort = r.effort;
    if (r.reasoningObject) out.reasoning = r.reasoningObject;
    if (r.thinking) out.thinking = r.thinking;
    if (r.extraBody) {
      for (const [k, v] of Object.entries(r.extraBody)) out[k] = v;
    }
    return out as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming;
  }

  private async promptSync(
    params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const response = await this.client.chat.completions.create({
      ...params,
      stream: false,
    }, signal ? { signal } : undefined).catch(retriedBySdk);

    const choice = response.choices[0];
    if (!choice) {
      return { messages: [], tokens_in: 0, tokens_out: 0 };
    }

    const message = parseResponse(choice, this.reasoning, this.provider);

    const cacheRead = readCachedTokens(response.usage);

    await notify("model_response", {
      text: message.text,
      tool_calls: message.tool_calls,
      stop_reason: choice.finish_reason ?? undefined,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
    });

    return {
      messages: [message],
      tokens_in: response.usage?.prompt_tokens ?? 0,
      stop_reason: choice.finish_reason ?? undefined,
      output_limit_reached: isOutputLimitStop(choice.finish_reason),
      tokens_out: response.usage?.completion_tokens ?? 0,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
    };
  }

  private async promptStreaming(
    params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const stream = await this.client.chat.completions.create({
      ...params,
      stream: true,
      stream_options: { include_usage: true },
    }, signal ? { signal } : undefined).catch(retriedBySdk);

    let fullText = "";
    let reasoningText = "";
    const toolCallAccumulator = new Map<
      number,
      { id: string; name: string; arguments: string; extraContent?: Record<string, unknown> }
    >();
    let messageExtraContent: Record<string, unknown> | undefined;

    let tokensIn = 0;
    let tokensOut = 0;
    let cacheRead: number | undefined;
    let finishReason: string | null = null;

    for await (const chunk of stream) {
      if (chunk.usage) {
        tokensIn = chunk.usage.prompt_tokens ?? 0;
        tokensOut = chunk.usage.completion_tokens ?? 0;
        cacheRead = readCachedTokens(chunk.usage) ?? cacheRead;
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = choice.delta;
      const deltaExtraContent = recordValue((delta as OpenAIMessage | undefined)?.extra_content);
      if (deltaExtraContent) messageExtraContent = deltaExtraContent;

      if (this.reasoning.enabled) {
        const reasoningDelta = readReasoningFromDelta(delta);
        if (reasoningDelta) {
          reasoningText += reasoningDelta;
          if (this.reasoning.includeInText) {
            notify("text_delta", { text: reasoningDelta, reasoning: true });
          }
        }
      }

      if (delta?.content) {
        fullText += delta.content;
        notify("text_delta", { text: delta.content });
      }

      if (delta?.tool_calls) {
        for (const tcDelta of delta.tool_calls) {
          const idx = tcDelta.index;
          if (!toolCallAccumulator.has(idx)) {
            toolCallAccumulator.set(idx, {
              id: tcDelta.id ?? `call_${crypto.randomUUID()}`,
              name: tcDelta.function?.name ?? "",
              arguments: "",
            });
          }
          const acc = toolCallAccumulator.get(idx)!;
          if (tcDelta.id) acc.id = tcDelta.id;
          if (tcDelta.function?.name) acc.name = tcDelta.function.name;
          if (tcDelta.function?.arguments) {
            acc.arguments += tcDelta.function.arguments;
          }
          const extraContent = recordValue((tcDelta as OpenAIToolCall).extra_content);
          if (extraContent) acc.extraContent = extraContent;
        }
      }
    }

    const toolCalls: ToolCall[] = [];
    for (const [, acc] of toolCallAccumulator) {
      const parsedArgs = safeJsonParse(acc.arguments);
      toolCalls.push({
        tool_name: acc.name,
        input_args: parsedArgs,
        id: acc.id,
        ...(acc.extraContent
          ? { provider_options: providerOptions(this.provider, acc.extraContent) }
          : {}),
      });

      await notify("tool_use", {
        id: acc.id,
        name: acc.name,
        input: parsedArgs,
      });
    }

    const text = this.reasoning.includeInText && reasoningText
      ? `<think>${reasoningText}</think>${fullText ? "\n" + fullText : ""}`
      : fullText;

    const message: Message = {
      sender: "agent",
      text,
      ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      ...(reasoningText && { reasoning_content: reasoningText }),
      ...(messageExtraContent
        ? { provider_options: providerOptions(this.provider, messageExtraContent) }
        : {}),
    };

    await notify("model_response_complete", {
      text: message.text,
      tool_calls: message.tool_calls,
      stop_reason: finishReason ?? undefined,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
    });

    return {
      messages: [message],
      tokens_in: tokensIn,
      stop_reason: finishReason ?? undefined,
      output_limit_reached: isOutputLimitStop(finishReason),
      tokens_out: tokensOut,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
    };
  }
}
