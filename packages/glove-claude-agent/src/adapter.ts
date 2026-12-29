import { randomUUID } from "node:crypto";
import { query, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { defaultToolCallIds, markRetriedByTransport, wholePrompt } from "glove-core/core";
import type { Message, ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core/core";
import type { IGloveRunnable } from "glove-core/glove";
import { fingerprint, messageBlocks, savedMessages, transcriptBlocks, type Block } from "./history";
import { SERVER_NAME, ToolBridge, type GloveHost } from "./tools";

/** The Claude session a conversation can carry on, and how much of Glove's history it has seen. */
export interface ClaudeAgentSession {
  readonly id: string;
  /** How many saved messages it has seen. */
  readonly messages: number;
  /** A fingerprint of those messages. */
  readonly fingerprint: string;
}

/** Keeps a conversation's session between processes. Losing it costs a rebuild, never history. */
export interface ClaudeAgentSessionStore {
  get(): Promise<ClaudeAgentSession | undefined>;
  set(session: ClaudeAgentSession | undefined): Promise<void>;
}

export interface ClaudeAgentAdapterOptions {
  /** A Claude model or alias. The Agent SDK's default when left out. */
  model?: string;
  /** Working directory of the Claude Code process. Sessions are kept per directory. */
  cwd?: string;
  /** Most model calls in one turn. Default 50. */
  maxTurns?: number;
  /** The Claude Code process's whole environment. `process.env` when left out. */
  env?: Options["env"];
  /** Where this conversation's session is kept. In memory when left out. */
  session?: ClaudeAgentSessionStore;
  /** Other Agent SDK settings. */
  sdk?: Pick<Options, "effort" | "thinking" | "fallbackModel" | "pathToClaudeCodeExecutable" | "spawnClaudeCodeProcess" | "stderr">;
}

/**
 * A Glove model that runs on the Claude Agent SDK.
 *
 * One `prompt()` is one whole turn: Claude Code runs the agent loop and calls
 * Glove's tools as it goes, and what comes back is the final reply. It has no
 * tool calls left in it, so Glove's own loop ends after that one step.
 *
 * Glove's store is the record of the conversation. The Claude session is a
 * cache of it: when the two no longer match, a new session is started from
 * Glove's history.
 *
 * One adapter serves one conversation. Call {@link attach} with the built agent
 * before its first request.
 */
export class ClaudeAgentAdapter implements ModelAdapter {
  readonly name: string;
  private systemPrompt = "";
  private host?: GloveHost;
  private running = false;
  private readonly session: ClaudeAgentSessionStore;
  private detach: () => void = () => undefined;

  constructor(private readonly options: ClaudeAgentAdapterOptions = {}) {
    this.name = `claude-agent:${options.model ?? "default"}`;
    let kept: ClaudeAgentSession | undefined;
    this.session = options.session ?? { get: async () => kept, set: async (next) => { kept = next; } };
  }

  /** Connect the built agent, whose tools and store the turn uses. */
  attach(agent: Pick<IGloveRunnable, "store" | "model" | "toolCallIds" | "runToolCall" | "getRuntimeContext" | "addTurnPreparer" | "compactIfFull">): this {
    if (!agent.runToolCall || !agent.compactIfFull) throw new Error("ClaudeAgentAdapter needs an agent with runToolCall and compactIfFull: update glove-core");
    this.host = {
      store: agent.store,
      toolCallIds: agent.toolCallIds ?? defaultToolCallIds,
      runToolCall: agent.runToolCall.bind(agent),
      getRuntimeContext: agent.getRuntimeContext.bind(agent),
    };
    // Glove compacts between the steps of its own loop, and this model leaves it none.
    this.detach();
    this.detach = agent.addTurnPreparer(async () => {
      if (agent.model === this) await agent.compactIfFull?.();
    });
    return this;
  }

  setSystemPrompt(systemPrompt: string): void {
    this.systemPrompt = systemPrompt;
  }

  async prompt(request: PromptRequest, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    if (!this.host) throw new Error("ClaudeAgentAdapter: call attach(agent) with the built agent before its first request");
    if (this.running) throw new Error("ClaudeAgentAdapter serves one conversation at a time: give each agent and subagent its own");
    this.running = true;
    try {
      signal?.throwIfAborted();
      const start = request.messages.findIndex((message) => message.is_compaction_request);
      return start < 0
        ? await this.turn(this.host, request, notify, signal)
        : await this.summary(request.messages, start, notify, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // Glove must not send this request again: a second run would repeat the tool calls.
      throw error instanceof Error ? markRetriedByTransport(error) : error;
    } finally {
      this.running = false;
    }
  }

  private async turn(host: GloveHost, request: PromptRequest, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    const { messages } = request;
    const saved = savedMessages(messages);
    const session = await this.matching(messages);
    // Until this turn is over the session is ahead of what can be vouched for:
    // a turn that stops partway is carried on from Glove's history instead.
    await this.session.set(undefined);

    const bridge = new ToolBridge(host, request.tools ?? [], notify, signal);
    let reply: Reply;
    try {
      reply = await this.run({ fresh: transcriptBlocks(messages), resumed: session && messageBlocks(unseen(messages, session.messages)), session, bridge, notify, signal });
      if (bridge.suspended) throw bridge.suspended;
    } catch (error) {
      await bridge.close();
      throw bridge.suspended ?? error;
    }
    const text = bridge.takeText() || reply.text;
    await notify("model_response_complete", { text, stop_reason: reply.stop_reason, ...reply.usage });
    await bridge.close();

    const history = [...saved, ...bridge.saved, ...(text.trim() ? [{ sender: "agent" as const, text }] : [])];
    await this.session.set({ id: reply.session, messages: history.length, fingerprint: fingerprint(history) });
    return { messages: [{ sender: "agent", text }], stop_reason: reply.stop_reason, prompt_tokens: reply.context, ...reply.usage };
  }

  /** Glove is compacting: answer on a copy of the session, with no tools. Its summary replaces the history, so the next turn starts a new one. */
  private async summary(messages: Message[], start: number, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    const session = await this.matching(messages, start);
    const reply = await this.run({ fresh: transcriptBlocks(messages), resumed: session && messageBlocks(messages.slice(start)), session, notify, signal });
    return { messages: [{ sender: "agent", text: reply.text }], stop_reason: reply.stop_reason, prompt_tokens: reply.context, ...reply.usage };
  }

  /**
   * The kept session, if everything it saw is still how the history begins,
   * and nothing after that was said by an agent: a session takes only the
   * person's side, so another model's reply would read as theirs. `end` is
   * where the history stops.
   */
  private async matching(messages: ReadonlyArray<Message>, end = messages.length): Promise<ClaudeAgentSession | undefined> {
    const session = await this.session.get();
    const saved = savedMessages(messages.slice(0, end));
    if (!session || session.messages > saved.length) return undefined;
    if (unseen(messages, session.messages).some((message) => message.sender === "agent")) return undefined;
    return fingerprint(saved.slice(0, session.messages)) === session.fingerprint ? session : undefined;
  }

  private async run(turn: Run): Promise<Reply> {
    if (!turn.session || !turn.resumed?.length) return this.send(turn, turn.fresh);
    try {
      return await this.send(turn, turn.resumed, turn.session.id);
    } catch (error) {
      // The session's file is gone: another machine, or cleaned up.
      if (!(error instanceof Error) || !error.message.includes("No conversation found")) throw error;
      return this.send(turn, turn.fresh);
    }
  }

  private async send({ bridge, notify, signal }: Run, content: Block[], resume?: string): Promise<Reply> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    // It may have aborted while the session was being looked up.
    if (signal?.aborted) abort();
    if (bridge) bridge.stop = abort;
    const { model, cwd, env, maxTurns = 50, sdk } = this.options;
    // The latest model call's prompt and output.
    let prompted = 0;
    let written = 0;
    try {
      for await (const message of query({
        prompt: once(content),
        options: {
          ...sdk,
          ...(model !== undefined && { model }),
          ...(cwd !== undefined && { cwd }),
          env: { ...(env ?? process.env), ...PLAIN_INPUT },
          ...(resume !== undefined && { resume }),
          // A summary is a question on the side: it leaves no session behind.
          ...(!bridge && { persistSession: false, ...(resume !== undefined && { forkSession: true }) }),
          maxTurns,
          // Rendered every turn: a session otherwise keeps the prompt it began with.
          systemPrompt: { type: "custom", prompt: this.systemPrompt, snapshot: false },
          // Only Glove's tools, and none of the machine's Claude Code settings.
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          ...(bridge?.size && { mcpServers: { [SERVER_NAME]: bridge.server() }, allowedTools: [`mcp__${SERVER_NAME}__*`] }),
          // Claude Code asks nobody. Glove's permission gates run inside each call.
          permissionMode: "dontAsk",
          includePartialMessages: true,
          abortController: controller,
        },
      })) {
        if (message.type === "stream_event") {
          const { event } = message;
          if (event.type === "message_delta") written = event.usage.output_tokens;
          if (bridge && event.type === "content_block_delta" && event.delta.type === "text_delta") await notify("text_delta", { text: event.delta.text });
        } else if (message.type === "assistant") {
          const { usage, content: blocks } = message.message;
          prompted = wholePrompt(usage.input_tokens, usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0);
          for (const block of blocks) {
            if (block.type === "text") bridge?.addText(block.text);
            else if (block.type === "tool_use") bridge?.reached(block.id);
          }
        } else if (message.type === "result") {
          if (message.subtype !== "success") throw new Error(message.errors.join("\n") || `Claude Code stopped: ${message.subtype}`);
          if (message.is_error) throw new Error(message.result || "Claude Code stopped with an error");
          const { usage } = message;
          return {
            text: message.result,
            stop_reason: message.stop_reason ?? "end_turn",
            session: message.session_id,
            // Glove adds `tokens_out` to this. Here that is the whole turn's output, and all but the last call's is in the last prompt already.
            context: Math.max(0, prompted - (usage.output_tokens - written)),
            usage: {
              tokens_in: usage.input_tokens,
              tokens_out: usage.output_tokens,
              cache_read_input_tokens: usage.cache_read_input_tokens,
              cache_creation_input_tokens: usage.cache_creation_input_tokens,
            },
          };
        }
      }
      throw new Error("Claude Code ended without a result");
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}

interface Run {
  /** What a new session is sent. */
  readonly fresh: Block[];
  /** What the matching session is sent. */
  readonly resumed?: Block[];
  readonly session?: ClaudeAgentSession;
  /** The turn's tools. A summary has none. */
  readonly bridge?: ToolBridge;
  readonly notify: NotifySubscribersFunction;
  readonly signal?: AbortSignal;
}

interface Reply {
  readonly text: string;
  readonly stop_reason: string;
  readonly session: string;
  /** The prompt of the turn's last model call, less the output of the calls before it. */
  readonly context: number;
  readonly usage: { tokens_in: number; tokens_out: number; cache_read_input_tokens: number; cache_creation_input_tokens: number };
}

/** What follows the first `seen` saved messages, with the request's own context where Glove put it. */
function unseen(messages: ReadonlyArray<Message>, seen: number): Message[] {
  let counted = 0;
  return messages.filter((message) => message.transient || ++counted > seen);
}

/**
 * Claude Code reads the last text of its input as if it was typed at its
 * prompt: `@path` puts that file of this machine in the conversation, and
 * `/name` runs one of its commands. What people write to an agent must do
 * neither, so the last text is always this one.
 */
const END_OF_INPUT: Block = { type: "text", text: "<end_of_input />" };
/** The same for files, from Claude Code's side. */
const PLAIN_INPUT = { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" };

async function* once(content: Block[]): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: [...content, END_OF_INPUT] }, parent_tool_use_id: null, uuid: randomUUID() };
}
