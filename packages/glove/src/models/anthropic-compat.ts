import Anthropic from "@anthropic-ai/sdk";
import type {
  Message,
  ToolCall,
  PromptRequest,
  ModelPromptResult,
  ModelAdapter,
  NotifySubscribersFunction,
  PromptCacheConfig,
  ResolvedPromptCache,
} from "../core";
import { isOutputLimitStop, markRetriedByTransport, resolvePromptCache, wholePrompt } from "../core";
import { applyAnthropicPromptCache, formatAnthropicMessages } from "./anthropic";

// Re-use the Anthropic adapter's formatting utilities
// but allow custom baseURL/apiKey for compatible APIs

// ─── Config ───────────────────────────────────────────────────────────────────

export interface AnthropicCompatAdapterConfig {
  /** Base URL for the Anthropic-compatible API. Required. */
  baseURL: string;
  /** API key. Pass an empty string if the endpoint doesn't require auth. */
  apiKey?: string;
  model: string;
  maxTokens?: number;
  stream?: boolean;
  /** Display name prefix, e.g. "my-proxy". Defaults to "anthropic-compat" */
  provider?: string;
  /** Request timeout in milliseconds. Defaults to 10 minutes (600000). */
  timeout?: number;
  /**
   * Prompt caching via Anthropic `cache_control` breakpoints. Pass `true` to
   * enable with defaults, or an object to tune the TTL. The compatible endpoint
   * must honour `cache_control` for this to have any effect. Defaults to off.
   */
  cache?: PromptCacheConfig;
}

// ─── Adapter ──────────────────────────────────────────────────────────────────

export class AnthropicCompatAdapter implements ModelAdapter {
  name: string;
  private client: Anthropic;
  private model: string;
  private maxTokens: number;
  private systemPrompt?: string;
  private useStreaming: boolean;
  private cache: ResolvedPromptCache;

  constructor(config: AnthropicCompatAdapterConfig) {
    const provider = config.provider ?? "anthropic-compat";
    this.name = `${provider}:${config.model}`;
    this.model = config.model;
    this.maxTokens = config.maxTokens ?? 8192;
    this.useStreaming = config.stream ?? false;
    this.cache = resolvePromptCache(config.cache);
    this.client = new Anthropic({
      apiKey: config.apiKey ?? "not-needed",
      baseURL: config.baseURL,
      ...(config.timeout != null && { timeout: config.timeout }),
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
    const messages = formatAnthropicMessages(request.messages, this.cache);
    const tools =
      request.tools?.length ? formatTools(request.tools) : undefined;

    const params: Anthropic.MessageCreateParams = applyAnthropicPromptCache(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        messages,
        ...(this.systemPrompt && { system: this.systemPrompt }),
        ...(tools && { tools }),
      },
      this.cache,
    );

    if (this.useStreaming) {
      return this.promptStreaming(params, notify, signal);
    }

    return this.promptSync(params, notify, signal);
  }

  private async promptSync(
    params: Anthropic.MessageCreateParams,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const response = await this.client.messages.create({
      ...params,
      stream: false,
    }, signal ? { signal } : undefined).catch(retriedByAnthropicSdk);

    const message = parseResponse(response.content);

    const cacheRead = response.usage.cache_read_input_tokens ?? undefined;
    const cacheCreate = response.usage.cache_creation_input_tokens ?? undefined;

    await notify("model_response", {
      text: message.text,
      tool_calls: message.tool_calls,
      stop_reason: response.stop_reason ?? undefined,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
      ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
    });

    return {
      messages: [message],
      tokens_in: response.usage.input_tokens,
      // Their input count leaves cached tokens out: the whole prompt adds them back.
      prompt_tokens: wholePrompt(response.usage.input_tokens, cacheRead, cacheCreate),
      stop_reason: response.stop_reason ?? undefined,
      output_limit_reached: isOutputLimitStop(response.stop_reason),
      tokens_out: response.usage.output_tokens,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
      ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
    };
  }

  private async promptStreaming(
    params: Anthropic.MessageCreateParams,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const stream = this.client.messages.stream(params, signal ? { signal } : undefined);

    if (signal) {
      signal.addEventListener("abort", () => stream.abort(), { once: true });
    }

    stream.on("text", (text) => {
      notify("text_delta", { text });
    });

    stream.on("contentBlock", (block) => {
      if (block.type === "tool_use") {
        notify("tool_use", {
          id: block.id,
          name: block.name,
          input: block.input,
        });
      }
    });

    // Until the response arrives, a failure is one the SDK already retried.
    let connected = false;
    stream.on("connect", () => { connected = true; });

    const finalMessage = await stream.finalMessage().catch((error: unknown) => {
      if (connected) throw error;
      return retriedByAnthropicSdk(error);
    });
    const message = parseResponse(finalMessage.content);

    const cacheRead = finalMessage.usage.cache_read_input_tokens ?? undefined;
    const cacheCreate =
      finalMessage.usage.cache_creation_input_tokens ?? undefined;

    await notify("model_response_complete", {
      text: message.text,
      tool_calls: message.tool_calls,
      stop_reason: finalMessage.stop_reason ?? undefined,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
      ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
    });

    return {
      messages: [message],
      tokens_in: finalMessage.usage.input_tokens,
      // Their input count leaves cached tokens out: the whole prompt adds them back.
      prompt_tokens: wholePrompt(finalMessage.usage.input_tokens, cacheRead, cacheCreate),
      stop_reason: finalMessage.stop_reason ?? undefined,
      output_limit_reached: isOutputLimitStop(finalMessage.stop_reason),
      tokens_out: finalMessage.usage.output_tokens,
      ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
      ...(cacheCreate != null && { cache_creation_input_tokens: cacheCreate }),
    };
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** As in the Anthropic adapter: errors the SDK raised before a response, after its own retries. */
function retriedByAnthropicSdk(error: unknown): never {
  throw error instanceof Anthropic.APIError ? markRetriedByTransport(error) : error;
}


import type { Tool } from "../core";
import { getToolJsonSchema } from "../core";

function formatTools(tools: Array<Tool<unknown>>): Array<Anthropic.Tool> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: getToolJsonSchema(tool) as Anthropic.Tool.InputSchema,
  }));
}

function parseResponse(content: Anthropic.ContentBlock[]): Message {
  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const block of content) {
    switch (block.type) {
      case "text":
        textParts.push(block.text);
        break;
      case "tool_use":
        toolCalls.push({
          tool_name: block.name,
          input_args: block.input,
          id: block.id,
        });
        break;
    }
  }

  return {
    sender: "agent",
    text: textParts.join(""),
    ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
  };
}
