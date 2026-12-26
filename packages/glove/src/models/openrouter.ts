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


// ─── Config ───────────────────────────────────────────────────────────────────

export interface OpenRouterAdapterConfig {
  apiKey?: string;
  model: string;
  maxTokens?: number;
  stream?: boolean;
  baseURL?: string;
  /**
   * Prompt caching via OpenRouter `cache_control` breakpoints (forwarded to
   * Anthropic / Gemini models). Pass `true` for defaults or an object to set
   * the TTL. The adapter always surfaces any provider-reported `cached_tokens`
   * on `ModelPromptResult.cache_read_input_tokens`. Defaults to off.
   */
  cache?: PromptCacheConfig;
}

// ─── Prompt cache helpers ──────────────────────────────────────────────────────

/**
 * Place OpenRouter `cache_control` breakpoints on the system message and the
 * latest user turn. OpenRouter forwards these to caching upstreams (Anthropic,
 * Gemini); providers that don't support them ignore the field. The latest-turn
 * breakpoint is skipped when that turn carries transient runtime context.
 */
function applyOpenRouterCacheControl(
  messages: Array<OpenAIMessage>,
  cache: ResolvedPromptCache,
  latestTurn: boolean = true,
): Array<OpenAIMessage> {
  if (!cache.enabled) return messages;

  const cache_control = { type: "ephemeral" as const, ttl: cache.ttl };
  const withBreakpoint = (msg: OpenAIMessage): OpenAIMessage => {
    const content = (msg as { content?: unknown }).content;
    if (typeof content === "string") {
      if (content.length === 0) return msg;
      return {
        ...msg,
        content: [{ type: "text", text: content, cache_control }],
      } as unknown as OpenAIMessage;
    }
    if (Array.isArray(content) && content.length > 0) {
      const parts = [...content];
      parts[parts.length - 1] = { ...parts[parts.length - 1], cache_control };
      return { ...msg, content: parts } as unknown as OpenAIMessage;
    }
    return msg;
  };

  const out = [...messages];
  const sysIdx = out.findIndex((m) => m.role === "system");
  if (sysIdx >= 0) out[sysIdx] = withBreakpoint(out[sysIdx]);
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

type OpenAIMessage = OpenAI.Chat.ChatCompletionMessageParam;
type OpenAITool = OpenAI.Chat.ChatCompletionTool;

function formatTools(tools: Array<Tool<unknown>>): Array<OpenAITool> {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: getToolJsonSchema(tool),
    },
  }));
}

function formatToolResultContent(tr: ToolResult): string {
  if (tr.result.status === "error") {
    const detail = tr.result.data
      ? (typeof tr.result.data === "string" ? tr.result.data : JSON.stringify(tr.result.data))
      : "";
    return `Error: ${tr.result.message ?? "Unknown error"}\n${detail}`.trim();
  }
  return typeof tr.result.data === "string"
    ? tr.result.data
    : JSON.stringify(tr.result.data);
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
          result.push({ type: "video_url", video_url: { url } });
        }
        break;
      case "document":
        // OpenAI doesn't have a native document block — describe it as text
        result.push({
          type: "text",
          text: `[Document attachment: ${part.source?.media_type ?? "document"}]`,
        });
        break;
    }
  }
  return result as OpenAI.Chat.ChatCompletionContentPart[];
}

// A single Glove Message may expand to multiple OpenAI messages because
// tool results are separate { role: "tool" } messages in the OpenAI format
// (unlike Anthropic where they are content blocks inside a user message).
function formatMessage(msg: Message): OpenAIMessage[] {
  const role: "user" | "assistant" =
    msg.sender === "agent" ? "assistant" : "user";

  // tool results → individual { role: "tool" } messages
  if (role === "user" && msg.tool_results?.length) {
    return msg.tool_results.map((tr) => ({
      role: "tool" as const,
      tool_call_id: tr.call_id ?? "_unknown",
      content: formatToolResultContent(tr),
    }));
  }

  // assistant message that made tool calls
  if (role === "assistant" && msg.tool_calls?.length) {
    return [
      {
        role: "assistant" as const,
        content: msg.text || null,
        tool_calls: msg.tool_calls.map((tc) => ({
          id: tc.id ?? `call_${crypto.randomUUID()}`,
          type: "function" as const,
          function: {
            name: tc.tool_name,
            arguments:
              typeof tc.input_args === "string"
                ? tc.input_args
                : JSON.stringify(tc.input_args ?? {}),
          },
        })),
      },
    ];
  }

  // multimodal content — only user messages support content part arrays in OpenAI
  if (msg.content?.length && role === "user") {
    return [{ role: "user" as const, content: formatContentParts(msg.content) }];
  }

  // plain text
  return [{ role, content: msg.text }];
}

function formatMessages(messages: Array<Message>): OpenAIMessage[] {
  // Stage 1: flatten — each Glove message may produce multiple OpenAI messages
  const flat: OpenAIMessage[] = [];
  for (const msg of messages) {
    flat.push(...formatMessage(msg));
  }

  // Stage 2: merge consecutive user messages (never merge tool or assistant)
  const merged: OpenAIMessage[] = [];
  for (const msg of flat) {
    const prev = merged[merged.length - 1];

    if (prev && prev.role === "user" && msg.role === "user") {
      prev.content = mergeUserContent(prev.content, msg.content);
    } else {
      merged.push(msg);
    }
  }

  // Stage 3: deduplicate tool result messages by tool_call_id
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

  // Stage 4: repair orphaned tool_calls — every assistant message with
  // tool_calls must be followed by matching { role: "tool" } messages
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

    // look ahead through immediately-following tool messages
    const foundIds = new Set<string>();
    let j = i + 1;
    while (j < deduped.length && deduped[j].role === "tool") {
      const toolMsg =
        deduped[j] as OpenAI.Chat.ChatCompletionToolMessageParam;
      foundIds.add(toolMsg.tool_call_id);
      j++;
    }

    // insert synthetic results for any missing IDs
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

function parseResponse(
  choice: OpenAI.Chat.ChatCompletion.Choice,
): Message {
  const msg = choice.message;
  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  if (msg.content) {
    textParts.push(msg.content);
  }

  if (msg.tool_calls?.length) {
    for (const tc of msg.tool_calls) {
      if (tc.type !== "function") continue;
      toolCalls.push({
        tool_name: tc.function.name,
        input_args: safeJsonParse(tc.function.arguments),
        id: tc.id,
      });
    }
  }

  return {
    sender: "agent",
    text: textParts.join(""),
    ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
  };
}

// ─── Adapter ─────────────────────────────────────────────────────────────────

export class OpenRouterAdapter implements ModelAdapter {
  name: string;
  private client: OpenAI;
  private model: string;
  private maxTokens: number;
  private systemPrompt?: string;
  private useStreaming: boolean;
  private cache: ResolvedPromptCache;

  constructor(config: OpenRouterAdapterConfig) {
    this.name = `openrouter:${config.model}`;
    this.model = config.model;
    this.maxTokens = config.maxTokens ?? 4096;
    this.useStreaming = config.stream ?? false;
    this.cache = resolvePromptCache(config.cache);
    this.client = new OpenAI({
      apiKey: config.apiKey ?? process.env.OPENROUTER_API_KEY,
      baseURL: config.baseURL ?? "https://openrouter.ai/api/v1",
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
    // System prompt is a message in the OpenAI format
    let messages: OpenAIMessage[] = [];
    if (this.systemPrompt) {
      messages.push({ role: "system", content: this.systemPrompt });
    }
    messages.push(...formatMessages(request.messages));
    messages = applyOpenRouterCacheControl(messages, this.cache, latestTurnIsPersisted(request.messages));

    const tools =
      request.tools?.length ? formatTools(request.tools) : undefined;

    const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      model: this.model,
      max_tokens: this.maxTokens,
      messages,
      ...(tools && { tools }),
    };

    if (this.useStreaming) {
      return this.promptStreaming(params, notify, signal);
    }

    return this.promptSync(params, notify, signal);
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

    const message = parseResponse(choice);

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
    // OpenAI streams tool call arguments as string fragments across chunks.
    // We accumulate them keyed by the tool_call index within the response.
    const toolCallAccumulator = new Map<
      number,
      { id: string; name: string; arguments: string }
    >();

    let tokensIn = 0;
    let tokensOut = 0;
    let cacheRead: number | undefined;
    let finishReason: string | null = null;

    for await (const chunk of stream) {
      // Usage arrives in the final chunk when stream_options.include_usage is set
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

      // text content delta
      if (delta?.content) {
        fullText += delta.content;
        notify("text_delta", { text: delta.content });
      }

      // tool call deltas — arrive incrementally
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
        }
      }
    }

    // assemble completed tool calls from accumulated deltas
    const toolCalls: ToolCall[] = [];
    for (const [, acc] of toolCallAccumulator) {
      const parsedArgs = safeJsonParse(acc.arguments);
      toolCalls.push({
        tool_name: acc.name,
        input_args: parsedArgs,
        id: acc.id,
      });

      await notify("tool_use", {
        id: acc.id,
        name: acc.name,
        input: parsedArgs,
      });
    }

    const message: Message = {
      sender: "agent",
      text: fullText,
      ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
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
