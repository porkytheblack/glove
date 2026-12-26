import { providers, resolveProviderApiKey, type ProviderDef } from "glove-core/models/providers";
import {
  formatMessages,
  applyOpenAICacheControl,
  type OpenAICompatReasoningOptions,
} from "glove-core/models/openai-compat";
import { applyAnthropicPromptCache } from "glove-core/models/anthropic";
import { formatMessages as formatMimoMessages, MIMO_DEFAULT_BASE_URL } from "glove-core/models/mimo";
import { resolvePromptCache, type Message } from "glove-core/core";
import type { ChatHandlerConfig, RemotePromptRequest, SerializedTool } from "./types";
import { createSSEStream, SSE_HEADERS } from "./sse";

// ─── Tool conversion ─────────────────────────────────────────────────────────

function toOpenAITools(tools?: SerializedTool[]) {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

function toAnthropicTools(tools?: SerializedTool[]) {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/**
 * Creates a Next.js App Router POST handler that streams LLM responses as SSE.
 *
 * ```ts
 * // app/api/chat/route.ts
 * import { createChatHandler } from "glove-next";
 *
 * export const POST = createChatHandler({
 *   provider: "openai",
 *   model: "gpt-4o-mini",
 * });
 * ```
 *
 * Supports the providers from `glove-core/models/providers` that have an HTTP API:
 * openai, anthropic, openrouter, vercel, gemini, minimax, kimi, glm, mimo, ollama, lmstudio.
 * Amazon Bedrock needs the AWS SDK: run the agent on your server with
 * glove-core's `BedrockAdapter` instead.
 *
 * The handler receives `RemotePromptRequest` and streams `RemoteStreamEvent`s
 * compatible with `glove-react`'s `useGlove({ endpoint })` mode.
 */
export function createChatHandler(
  config: ChatHandlerConfig,
): (req: Request) => Promise<Response> {
  const providerDef = providers[config.provider];
  if (!providerDef) {
    throw new Error(
      `Unknown provider "${config.provider}". Available: ${Object.keys(providers).join(", ")}`,
    );
  }

  // It has no HTTP address: a request would go to OpenAI's, with the AWS key id.
  if (providerDef.format === "bedrock") {
    throw new Error(
      `createChatHandler does not support "${config.provider}": ${providerDef.name} needs the AWS SDK. ` +
      `Run the agent on your server with glove-core's BedrockAdapter instead.`,
    );
  }

  const model = config.model ?? providerDef.defaultModel;
  if (!model) {
    throw new Error(
      `No model specified for provider "${providerDef.name}". Pass a model name.`,
    );
  }
  const maxTokens = config.maxTokens ?? providerDef.defaultMaxTokens;

  if (providerDef.format === "anthropic") {
    return createAnthropicHandler(providerDef, model, maxTokens, config);
  }

  if (providerDef.format === "mimo") {
    return createMimoHandler(providerDef, model, maxTokens, config);
  }

  return createOpenAIHandler(providerDef, model, maxTokens, config);
}

// ─── OpenAI-compat handler (openai, openrouter, vercel, gemini, minimax, kimi, glm, ollama, lmstudio)

/** Normalise the handler-side reasoning config the same way the adapter does. */
function resolveHandlerReasoning(
  config: ChatHandlerConfig,
): { enabled: boolean; includeInText: boolean; echo: boolean; extra: Record<string, unknown> } {
  const r = config.reasoning;
  const rObj = typeof r === "object" && r !== null ? r : undefined;

  // Fold legacy top-level fields (`reasoningEffort`, `includeReasoningInText`)
  // into the structured shape so existing callers keep working. An explicit
  // `reasoning` object wins on conflict.
  const detailed: OpenAICompatReasoningOptions = {
    ...(config.reasoningEffort != null && { effort: config.reasoningEffort }),
    ...(config.includeReasoningInText != null && {
      includeInText: config.includeReasoningInText,
    }),
    ...rObj,
  };

  const extra: Record<string, unknown> = {};
  if (detailed.effort) extra.reasoning_effort = detailed.effort;
  if (detailed.reasoningObject) extra.reasoning = detailed.reasoningObject;
  if (detailed.thinking) extra.thinking = detailed.thinking;
  if (detailed.extraBody) {
    for (const [k, v] of Object.entries(detailed.extraBody)) extra[k] = v;
  }

  // Enable capture if the caller asked for it explicitly (boolean true /
  // object) or set any reasoning-related field truthily on the way in.
  // Explicit `includeReasoningInText: false` is a no-op — it doesn't
  // backdoor capture on.
  const enabled =
    r === true ||
    rObj !== undefined ||
    detailed.includeInText === true ||
    detailed.effort !== undefined ||
    Object.keys(extra).length > 0;

  return {
    enabled,
    includeInText: detailed.includeInText ?? false,
    echo: detailed.echo ?? enabled,
    extra,
  };
}

function readReasoningDelta(delta: unknown): string | undefined {
  if (!delta || typeof delta !== "object") return undefined;
  const d = delta as Record<string, unknown>;
  const rc = d.reasoning_content;
  if (typeof rc === "string" && rc.length > 0) return rc;
  const r = d.reasoning;
  if (typeof r === "string" && r.length > 0) return r;
  return undefined;
}

function createOpenAIHandler(
  providerDef: ProviderDef,
  model: string,
  maxTokens: number,
  config: ChatHandlerConfig,
) {
  let clientPromise: Promise<any> | null = null;
  const reasoning = resolveHandlerReasoning(config);
  const cache = resolvePromptCache(config.cache);

  function getClient() {
    if (!clientPromise) {
      clientPromise = import("openai").then((mod) => {
        const OpenAI = mod.default;
        const apiKey = config.apiKey ?? resolveProviderApiKey(providerDef);
        if (providerDef.requiresApiKey !== false && !apiKey) {
          throw new Error(
            `No API key for ${providerDef.name}. Set ${providerDef.envVar} env var or pass apiKey.`,
          );
        }
        return new OpenAI({
          apiKey: apiKey ?? "not-needed",
          baseURL: config.baseURL ?? providerDef.baseURL,
        });
      });
    }
    return clientPromise;
  }

  return async function POST(req: Request): Promise<Response> {
    const body: RemotePromptRequest = await req.json();
    const client = await getClient();

    const messages = applyOpenAICacheControl(
      [
        { role: "system" as const, content: body.systemPrompt },
        ...formatMessages(body.messages as Message[], reasoning.echo),
      ],
      cache,
      providerDef.id,
    );
    const tools = toOpenAITools(body.tools);

    const stream = await client.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages,
      ...(tools ? { tools } : {}),
      ...reasoning.extra,
      stream: true,
      stream_options: { include_usage: true },
    });

    const readable = createSSEStream(async (send) => {
      let fullText = "";
      let reasoningText = "";
      const toolCallAcc = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();
      let tokensIn = 0;
      let tokensOut = 0;
      let cacheRead: number | undefined;
      let stopReason: string | undefined;

      for await (const chunk of stream) {
        if (chunk.usage) {
          tokensIn = chunk.usage.prompt_tokens ?? 0;
          tokensOut = chunk.usage.completion_tokens ?? 0;
          cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ?? cacheRead;
        }

        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) stopReason = choice.finish_reason;

        if (reasoning.enabled) {
          const reasoningDelta = readReasoningDelta(choice.delta);
          if (reasoningDelta) {
            reasoningText += reasoningDelta;
            if (reasoning.includeInText) {
              send({ type: "text_delta", text: reasoningDelta, reasoning: true });
            }
          }
        }

        if (choice.delta?.content) {
          fullText += choice.delta.content;
          send({ type: "text_delta", text: choice.delta.content });
        }

        if (choice.delta?.tool_calls) {
          for (const tc of choice.delta.tool_calls) {
            if (!toolCallAcc.has(tc.index)) {
              toolCallAcc.set(tc.index, {
                id: tc.id ?? `call_${crypto.randomUUID()}`,
                name: tc.function?.name ?? "",
                arguments: "",
              });
            }
            const acc = toolCallAcc.get(tc.index)!;
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments)
              acc.arguments += tc.function.arguments;
          }
        }
      }

      // Emit accumulated tool calls
      const toolCalls = [...toolCallAcc.values()].map((acc) => {
        let input: unknown;
        try {
          input = JSON.parse(acc.arguments);
        } catch {
          input = acc.arguments;
        }
        send({ type: "tool_use", id: acc.id, name: acc.name, input });
        return { tool_name: acc.name, input_args: input, id: acc.id };
      });

      const visibleText =
        reasoning.includeInText && reasoningText
          ? `<think>${reasoningText}</think>${fullText ? "\n" + fullText : ""}`
          : fullText;

      send({
        type: "done",
        message: {
          sender: "agent",
          text: visibleText,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          ...(reasoningText && { reasoning_content: reasoningText }),
        },
        tokens_in: tokensIn,
        tokens_out: tokensOut,
        ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
        ...(stopReason && { stop_reason: stopReason }),
      });
    });

    return new Response(readable, { headers: SSE_HEADERS });
  };
}

// ─── Anthropic handler ───────────────────────────────────────────────────────

function createAnthropicHandler(
  providerDef: ProviderDef,
  model: string,
  maxTokens: number,
  config: ChatHandlerConfig,
) {
  let clientPromise: Promise<any> | null = null;
  const cache = resolvePromptCache(config.cache);

  function getClient() {
    if (!clientPromise) {
      clientPromise = import("@anthropic-ai/sdk").then((mod) => {
        const Anthropic = mod.default;
        const apiKey = config.apiKey ?? process.env[providerDef.envVar];
        if (!apiKey) {
          throw new Error(
            `No API key for ${providerDef.name}. Set ${providerDef.envVar} env var or pass apiKey.`,
          );
        }
        return new Anthropic({ apiKey, ...(config.baseURL ? { baseURL: config.baseURL } : {}) });
      });
    }
    return clientPromise;
  }

  return async function POST(req: Request): Promise<Response> {
    const body: RemotePromptRequest = await req.json();
    const client = await getClient();

    // Dynamically import the Anthropic message formatter
    const { formatAnthropicMessages } = await import(
      "glove-core/models/anthropic"
    );
    const messages = formatAnthropicMessages(body.messages as Message[]);
    const tools = toAnthropicTools(body.tools);

    const readable = createSSEStream(async (send) => {
      let fullText = "";
      const toolCalls: Array<{
        tool_name: string;
        input_args: unknown;
        id: string;
      }> = [];

      const params = applyAnthropicPromptCache(
        {
          model,
          max_tokens: maxTokens,
          messages,
          system: body.systemPrompt,
          ...(tools ? { tools } : {}),
        } as Parameters<typeof applyAnthropicPromptCache>[0],
        cache,
      );

      const stream = client.messages.stream(params);

      stream.on("text", (text: string) => {
        fullText += text;
        send({ type: "text_delta", text });
      });

      stream.on("contentBlock", (block: any) => {
        if (block.type === "tool_use") {
          send({
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: block.input,
          });
          toolCalls.push({
            tool_name: block.name,
            input_args: block.input,
            id: block.id,
          });
        }
      });

      const finalMessage = await stream.finalMessage();

      // Fallback: extract text from content blocks if not accumulated
      if (!fullText) {
        fullText = finalMessage.content
          .filter((b: any) => b.type === "text")
          .map((b: any) => b.text)
          .join("");
      }

      send({
        type: "done",
        message: {
          sender: "agent",
          text: fullText,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        tokens_in: finalMessage.usage.input_tokens,
        tokens_out: finalMessage.usage.output_tokens,
        ...(finalMessage.usage.cache_read_input_tokens != null && {
          cache_read_input_tokens: finalMessage.usage.cache_read_input_tokens,
        }),
        ...(finalMessage.usage.cache_creation_input_tokens != null && {
          cache_creation_input_tokens: finalMessage.usage.cache_creation_input_tokens,
        }),
        ...(finalMessage.stop_reason && { stop_reason: finalMessage.stop_reason }),
      });
    });

    return new Response(readable, { headers: SSE_HEADERS });
  };
}

// ─── MiMo handler ────────────────────────────────────────────────────────────
//
// MiMo's wire format is OpenAI-compatible but adds `reasoning_content` to both
// streaming deltas and assistant messages, and the API rejects multi-turn
// requests where an assistant turn that produced `tool_calls` doesn't echo its
// reasoning back. The MiMo formatter handles that round-trip; the rest of the
// handler mirrors the OpenAI branch.

function createMimoHandler(
  providerDef: ProviderDef,
  model: string,
  maxTokens: number,
  config: ChatHandlerConfig,
) {
  let clientPromise: Promise<any> | null = null;
  const includeReasoningInText = config.includeReasoningInText ?? false;
  // MiMo only accepts low/medium/high — the GPT-5 "minimal" value is dropped.
  const reasoningEffort =
    config.reasoningEffort && config.reasoningEffort !== "minimal"
      ? config.reasoningEffort
      : undefined;

  function getClient() {
    if (!clientPromise) {
      clientPromise = import("openai").then((mod) => {
        const OpenAI = mod.default;
        const apiKey = config.apiKey ?? process.env[providerDef.envVar];
        if (!apiKey) {
          throw new Error(
            `No API key for ${providerDef.name}. Set ${providerDef.envVar} env var or pass apiKey.`,
          );
        }
        return new OpenAI({
          apiKey,
          baseURL:
            config.baseURL ??
            process.env.MIMO_BASE_URL ??
            providerDef.baseURL ??
            MIMO_DEFAULT_BASE_URL,
        });
      });
    }
    return clientPromise;
  }

  return async function POST(req: Request): Promise<Response> {
    const body: RemotePromptRequest = await req.json();
    const client = await getClient();

    const messages = [
      { role: "system" as const, content: body.systemPrompt },
      ...formatMimoMessages(body.messages as Message[]),
    ];
    const tools = toOpenAITools(body.tools);

    const stream = await client.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages,
      ...(tools ? { tools } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      stream: true,
      stream_options: { include_usage: true },
    });

    const readable = createSSEStream(async (send) => {
      let fullText = "";
      let reasoningText = "";
      const toolCallAcc = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();
      let tokensIn = 0;
      let tokensOut = 0;
      let cacheRead: number | undefined;
      let stopReason: string | undefined;

      for await (const chunk of stream) {
        if (chunk.usage) {
          tokensIn = chunk.usage.prompt_tokens ?? 0;
          tokensOut = chunk.usage.completion_tokens ?? 0;
          cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ?? cacheRead;
        }

        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) stopReason = choice.finish_reason;

        const delta = choice.delta as {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: any[];
        } | undefined;

        if (delta?.reasoning_content) {
          reasoningText += delta.reasoning_content;
          if (includeReasoningInText) {
            send({ type: "text_delta", text: delta.reasoning_content, reasoning: true });
          }
        }

        if (delta?.content) {
          fullText += delta.content;
          send({ type: "text_delta", text: delta.content });
        }

        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (!toolCallAcc.has(tc.index)) {
              toolCallAcc.set(tc.index, {
                id: tc.id ?? `call_${crypto.randomUUID()}`,
                name: tc.function?.name ?? "",
                arguments: "",
              });
            }
            const acc = toolCallAcc.get(tc.index)!;
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments)
              acc.arguments += tc.function.arguments;
          }
        }
      }

      const toolCalls = [...toolCallAcc.values()].map((acc) => {
        let input: unknown;
        try {
          input = JSON.parse(acc.arguments);
        } catch {
          input = acc.arguments;
        }
        send({ type: "tool_use", id: acc.id, name: acc.name, input });
        return { tool_name: acc.name, input_args: input, id: acc.id };
      });

      const visibleText = includeReasoningInText && reasoningText
        ? `<think>${reasoningText}</think>${fullText ? "\n" + fullText : ""}`
        : fullText;

      send({
        type: "done",
        message: {
          sender: "agent",
          text: visibleText,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
          ...(reasoningText && { reasoning_content: reasoningText }),
        },
        tokens_in: tokensIn,
        tokens_out: tokensOut,
        ...(cacheRead != null && { cache_read_input_tokens: cacheRead }),
        ...(stopReason && { stop_reason: stopReason }),
      });
    });

    return new Response(readable, { headers: SSE_HEADERS });
  };
}
