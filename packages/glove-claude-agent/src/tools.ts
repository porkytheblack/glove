import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getToolJsonSchema, issueToolCallUid, isTurnSuspended } from "glove-core/core";
import type { Message, NotifySubscribersFunction, StoreAdapter, Tool, ToolCall, ToolCallIdAdapter, ToolResult, ToolResultData } from "glove-core/core";
import type { IGloveRunnable } from "glove-core/glove";
import { messageBlocks, resultText, type Block } from "./history";

export const SERVER_NAME = "glove";

/** What the adapter uses of a built Glove agent. */
export interface GloveHost {
  readonly store: StoreAdapter;
  readonly toolCallIds: ToolCallIdAdapter;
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
  private closed = false;
  private readonly arrived = new Set<string>();
  private readonly waiting = new Map<string, () => void>();
  private line: Promise<unknown> = Promise.resolve();
  private context?: Promise<Block[]>;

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

  /** The turn's messages were read up to this call. */
  reached(id: string): void {
    this.arrived.add(id);
    this.waiting.get(id)?.();
  }

  /** A call can come in while subscribers are still taking the text before it. It waits, so the two are reported and saved in order. */
  private async arrival(id: unknown): Promise<void> {
    if (typeof id !== "string" || this.closed || this.arrived.has(id)) return;
    await new Promise<void>((resolve) => { this.waiting.set(id, resolve); });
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
        // A long result otherwise goes to a file, which Claude has no tool to read. This is the most the setting takes.
        _meta: { "anthropic/alwaysLoad": true, "anthropic/maxResultSizeChars": 500_000 },
        inputSchema: getToolJsonSchema(tool, { objectRoot: true }) as { type: "object" },
      })),
    }));
    // One at a time, as in Glove's own loop.
    instance.server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      const answer = this.line.then(async () => {
        await this.arrival(params._meta?.["claudecode/toolUseId"]);
        return this.call(params.name, params.arguments ?? {});
      });
      this.line = answer.catch(() => undefined);
      return answer;
    });
    return { type: "sdk", name: SERVER_NAME, instance: instance as unknown as McpSdkServerConfigWithInstance["instance"] };
  }

  private async call(name: string, input: unknown): Promise<CallToolResult> {
    const over = () => ({ content: [{ type: "text" as const, text: "The turn is over: this call did not run." }], isError: true });
    if (this.closed || this.suspended || this.signal?.aborted) return over();
    const id = randomUUID();
    const call: ToolCall = { id, tool_name: name, input_args: input };
    const uid = call.uid = await issueToolCallUid(this.host.toolCallIds, call);
    await this.notify("tool_use", { id, uid, name, input });

    const started = Date.now();
    let result: ToolResultData;
    try {
      result = await this.host.runToolCall({ name, input, uid }, { signal: this.signal, inTurn: true });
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
    // Only acknowledged so far: Glove runs it when the turn ends.
    const deferred = result.status === "success" && this.tools.some((tool) => tool.name === name && tool.deferred);
    await this.append(
      { sender: "agent", text: this.takeText(), tool_calls: [call] },
      { sender: "user", text: "tool results", tool_results: [{ tool_name: name, call_id: id, call_uid: uid, result, duration_ms: Date.now() - started, ...(deferred && { deferred }) } satisfies ToolResult] },
    );
    return {
      content: [{ type: "text", text: resultText(result) }, ...await this.changedContext()],
      isError: result.status !== "success",
    };
  }

  /** The turn is over: no further call runs, and the one that is running is waited for. */
  async close(): Promise<void> {
    this.closed = true;
    for (const release of this.waiting.values()) release();
    await this.line;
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
    return JSON.stringify(now) === JSON.stringify(before) ? [] : now.map(resultBlock);
  }

  private async readContext(): Promise<Block[]> {
    return messageBlocks(await this.host.getRuntimeContext(this.signal, "iteration"));
  }
}

/** Context as part of a tool result, which takes text and inline images. */
function resultBlock(block: Block): CallToolResult["content"][number] {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "image" && block.source.type === "base64") return { type: "image", data: block.source.data, mimeType: block.source.media_type };
  const url = "source" in block && typeof block.source === "object" && "url" in block.source ? `: ${block.source.url}` : "";
  return { type: "text", text: `[${block.type} changed${url}]` };
}
