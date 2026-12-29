import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { deferredToolAcknowledgement, deferredToolResultsMessage, getToolJsonSchema, isTurnSuspended } from "glove-core/core";
import type { Message, NotifySubscribersFunction, StoreAdapter, Tool, ToolCall, ToolResult, ToolResultData } from "glove-core/core";
import type { IGloveRunnable } from "glove-core/glove";
import { messageBlocks, resultText } from "./history";

export const SERVER_NAME = "glove";

/** What the adapter uses of a built Glove agent. */
export interface GloveHost {
  readonly store: StoreAdapter;
  runToolCall: NonNullable<IGloveRunnable["runToolCall"]>;
  getRuntimeContext: IGloveRunnable["getRuntimeContext"];
}

/**
 * One turn's tools. Claude Code takes custom tools over MCP, so they are
 * offered on an MCP server object in this process, and each call is run by
 * Glove's executor and saved to Glove's history.
 */
export class ToolBridge {
  /** What this turn added to the store, in order. */
  readonly saved: Message[] = [];
  /** Set when a call has to wait for a decision: the turn ends here and Glove resumes it later. */
  suspended?: Error;
  /** Ends the Claude Code turn. */
  stop: () => void = () => undefined;
  private text: string[] = [];
  private readonly queued: ToolCall[] = [];
  private closed = false;
  private line: Promise<unknown> = Promise.resolve();
  private context?: Promise<string>;

  constructor(
    private readonly host: GloveHost,
    private readonly tools: ReadonlyArray<Tool<unknown>>,
    private readonly notify: NotifySubscribersFunction,
    private readonly signal?: AbortSignal,
  ) {}

  get size(): number {
    return this.tools.length;
  }

  /** Text Claude wrote. It is saved with the next tool call, or is the reply. */
  addText(text: string): void {
    if (text.trim()) this.text.push(text);
  }

  takeText(): string {
    return this.text.splice(0).join("\n\n");
  }

  server(): McpSdkServerConfigWithInstance {
    this.context = this.readContext();
    // Handled when it is read, which may be never.
    this.context.catch(() => undefined);
    const instance = new McpServer({ name: SERVER_NAME, version: "1.0.0" }, { capabilities: { tools: {} } });
    instance.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        // Every schema goes out with the request: Claude Code otherwise lists tools by name and loads them on demand.
        _meta: { "anthropic/alwaysLoad": true },
        inputSchema: getToolJsonSchema(tool, { objectRoot: true }) as { type: "object" },
      })),
    }));
    // One at a time, as in Glove's own loop.
    instance.server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      const answer = this.line.then(() => this.call(params.name, params.arguments ?? {}));
      this.line = answer.catch(() => undefined);
      return answer;
    });
    return { type: "sdk", name: SERVER_NAME, instance: instance as unknown as McpSdkServerConfigWithInstance["instance"] };
  }

  private async call(name: string, input: unknown): Promise<CallToolResult> {
    const over = () => ({ content: [{ type: "text" as const, text: "The turn is over: this call did not run." }], isError: true });
    if (this.closed || this.suspended || this.signal?.aborted) return over();
    const uid = randomUUID();
    const call: ToolCall = { id: uid, uid, tool_name: name, input_args: input };
    await this.notify("tool_use", { id: uid, uid, name, input });

    if (this.tools.find((tool) => tool.name === name)?.deferred) {
      this.queued.push(call);
      await this.notify("tool_use_deferred", { id: uid, uid, name, input });
      const text = deferredToolAcknowledgement(name);
      await this.save(call, { tool_name: name, call_id: uid, call_uid: uid, result: { status: "success", data: text }, deferred: true });
      return { content: [{ type: "text", text }] };
    }

    const started = Date.now();
    let result: ToolResultData;
    try {
      result = await this.host.runToolCall({ name, input, uid }, { signal: this.signal });
    } catch (error) {
      if (isTurnSuspended(error)) {
        // Saved without a result: that is what Glove's resumeToolCalls picks up.
        this.suspended = error;
        await this.append({ sender: "agent", text: this.takeText(), tool_calls: [call] });
        this.stop();
        return over();
      }
      result = { status: this.signal?.aborted ? "aborted" : "error", data: null, message: error instanceof Error ? error.message : String(error) };
    }
    await this.save(call, { tool_name: name, call_id: uid, call_uid: uid, result, duration_ms: Date.now() - started });
    return {
      content: [{ type: "text", text: resultText(result) }, ...await this.changedContext()],
      isError: result.status !== "success",
    };
  }

  /**
   * The turn is over. Deferred calls run now if it finished, and are dropped
   * if it failed. Returns whether there were any.
   */
  async close(how: "finished" | "failed"): Promise<boolean> {
    this.closed = true;
    await this.line;
    const calls = this.queued.splice(0);
    if (!calls.length) return false;
    const results: ToolResult[] = [];
    for (const { tool_name, input_args, uid } of calls) {
      const answered = { tool_name, call_id: uid, call_uid: uid };
      if (how === "failed" || this.signal?.aborted) {
        const result: ToolResultData = { status: "aborted", data: null, message: "Did not run: the turn it was queued in did not finish." };
        await this.notify("tool_use_result", { ...answered, id: uid, uid, name: tool_name, result });
        results.push({ ...answered, result });
        continue;
      }
      const result = await this.host.runToolCall({ name: tool_name, input: input_args, uid }, { signal: this.signal })
        .catch((error: unknown): ToolResultData => ({ status: "error", data: null, message: error instanceof Error ? error.message : String(error) }));
      results.push({ ...answered, result });
    }
    await this.append(deferredToolResultsMessage(results));
    return true;
  }

  private save(call: ToolCall, result: ToolResult): Promise<void> {
    return this.append(
      { sender: "agent", text: this.takeText(), tool_calls: [call] },
      { sender: "user", text: "tool results", tool_results: [result] },
    );
  }

  private async append(...messages: Message[]): Promise<void> {
    await this.host.store.appendMessages(messages);
    this.saved.push(...messages);
  }

  /** Per-step context goes out with the turn's request. When a tool changed it, the new value goes back with that tool's result. */
  private async changedContext(): Promise<CallToolResult["content"]> {
    const before = await this.context?.catch(() => undefined);
    this.context = this.readContext();
    const now = await this.context;
    return now && now !== before ? [{ type: "text", text: now }] : [];
  }

  private async readContext(): Promise<string> {
    const messages = await this.host.getRuntimeContext(this.signal, "iteration");
    return messageBlocks(messages).map((block) => (block.type === "text" ? block.text : `[${block.type} changed]`)).join("\n\n");
  }
}
