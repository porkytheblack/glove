/**
 * The tool gateway: every tool call a thread makes passes through here.
 *
 * In order: PreToolUse hooks, the permission policy, a person's approval
 * when the policy asks, the tool itself (a throw becomes an error result),
 * a bound on what goes back to the model, then PostToolUse hooks.
 */
import { getToolJsonSchema, type GloveFoldArgs, type IGloveRunnable, type Tool, type ToolResultData } from "glove-core";
import type { z } from "zod";
import type { CallDescriptor, CallKind, Decision } from "./permissions.js";
import type { Session } from "./session.js";
import type { LetherThread } from "./threads.js";

export interface ToolOutput {
  ok: boolean;
  /** What the model reads. */
  text: string;
}

export interface LetherTool<I> {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  kind: CallKind;
  /**
   * The paths or command a call touches, for the policy. May throw for a path
   * outside the root. `tool` names the tool whose rules apply when they are
   * not this one's: verify runs commands, so shell rules govern it.
   */
  describe?: (input: I) => { paths?: string[]; command?: string; tool?: string };
  run: (input: I, signal?: AbortSignal) => Promise<ToolOutput>;
}

export interface GatewayRecord {
  thread: string;
  tool: string;
  decision: Decision;
  ok: boolean;
  durationMs: number;
}

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

function bound(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.6);
  return `${text.slice(0, head)}\n… ${text.length - max} characters omitted; narrow the request to see them …\n${text.slice(-(max - head))}`;
}

function asText(result: ToolResultData): string {
  const body = typeof result.data === "string" ? result.data : result.data === undefined ? "" : JSON.stringify(result.data, null, 2);
  return result.status === "success" ? body : [result.message, body].filter(Boolean).join("\n");
}

export class Gateway {
  /** One entry per call, in order. */
  readonly records: GatewayRecord[] = [];
  private readonly maxResultChars: number;

  constructor(
    private readonly session: Session,
    private readonly thread: LetherThread,
    options: { maxResultChars?: number } = {},
  ) {
    this.maxResultChars = options.maxResultChars ?? 24_000;
  }

  /** Fold arguments for a Lether tool, with the gateway around its `run`. */
  fold<I>(tool: LetherTool<I>): GloveFoldArgs<I> {
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      do: (input, _display, _glove, signal) => this.invoke(
        tool.name,
        tool.kind,
        input,
        (value) => tool.describe?.(value as I) ?? {},
        (value, innerSignal) => tool.run(value as I, innerSignal),
        signal,
      ),
    };
  }

  /**
   * Put the gateway around every tool the agent has that did not come through
   * `fold` (MCP tools, skills, anything a project mounted). Returns their names.
   */
  wrapForeign(agent: IGloveRunnable, own: ReadonlySet<string>, kindOf: (tool: string) => CallKind = () => "other"): string[] {
    const wrapped: string[] = [];
    for (const tool of [...agent.tools] as Tool<unknown>[]) {
      if (own.has(tool.name)) continue;
      const next: GloveFoldArgs<unknown> = {
        name: tool.name,
        description: tool.description,
        ...(tool.input_schema ? { inputSchema: tool.input_schema } : { jsonSchema: getToolJsonSchema(tool) }),
        do: (input, _display, _glove, signal) => this.invoke(
          tool.name,
          kindOf(tool.name),
          input,
          () => ({}),
          async (value, innerSignal) => {
            const result = await tool.run(value, undefined as never, innerSignal);
            return { ok: result.status === "success", text: asText(result) };
          },
          signal,
        ),
      };
      agent.replaceTools([tool.name], [next]);
      wrapped.push(tool.name);
    }
    return wrapped;
  }

  private async invoke(
    name: string,
    kind: CallKind,
    rawInput: unknown,
    describe: (input: unknown) => { paths?: string[]; command?: string; tool?: string },
    run: (input: unknown, signal?: AbortSignal) => Promise<ToolOutput>,
    signal?: AbortSignal,
  ): Promise<ToolResultData> {
    const started = Date.now();
    const { session, thread } = this;
    const refuse = (decision: Decision, reason: string): ToolResultData => {
      this.records.push({ thread: thread.id, tool: name, decision, ok: false, durationMs: Date.now() - started });
      return { status: "error", message: reason, data: reason };
    };

    const before = await session.hooks.emit("PreToolUse", { thread: thread.id, tool: name, input: rawInput }, signal);
    const input = before.input !== undefined ? before.input : rawInput;

    let call: CallDescriptor;
    try {
      call = { tool: name, kind, ...describe(input) };
      call.tool ??= name;
    } catch (cause) {
      return refuse("deny", cause instanceof Error ? cause.message : String(cause));
    }
    let verdict = session.policyFor(thread).decide(call);
    // A hook can tighten the policy, and can spare a prompt, but cannot lift a deny.
    if (before.decision && verdict.decision !== "deny") {
      if (RANK[before.decision] > RANK[verdict.decision] || (before.decision === "allow" && verdict.decision === "ask")) {
        verdict = { decision: before.decision, reason: before.reason ?? `A PreToolUse hook returned ${before.decision}.` };
      }
    }
    if (verdict.decision === "ask") {
      const asked = await session.hooks.emit("PermissionRequest", { thread: thread.id, tool: name, input, reason: verdict.reason }, signal);
      if (asked.decision === "deny") verdict = { decision: "deny", reason: asked.reason ?? "A PermissionRequest hook denied it." };
      else if (asked.decision === "allow") verdict = { decision: "allow", reason: asked.reason ?? "A PermissionRequest hook allowed it." };
      else if (!session.approve) verdict = { decision: "deny", reason: `${verdict.reason} Nobody is present to approve it.` };
      else if (await session.approve({ thread: thread.id, call, input, verdict })) verdict = { decision: "allow", reason: "Approved." };
      else verdict = { decision: "deny", reason: "The user declined this call. Do not retry it unchanged; ask what they want instead." };
    }
    if (verdict.decision === "deny") return refuse("deny", `Not run: ${verdict.reason}`);

    let output: ToolOutput;
    try {
      output = await run(input, signal);
    } catch (cause) {
      if (signal?.aborted) {
        this.records.push({ thread: thread.id, tool: name, decision: "allow", ok: false, durationMs: Date.now() - started });
        return { status: "aborted", message: "The call was cancelled.", data: null };
      }
      output = { ok: false, text: cause instanceof Error ? cause.message : String(cause) };
    }

    const after = await session.hooks.emit(output.ok ? "PostToolUse" : "PostToolUseFailure", { thread: thread.id, tool: name, input, result: output.text }, signal);
    let text = bound(output.text, this.maxResultChars);
    const notes = [...before.context, ...after.context];
    if (after.decision === "deny") notes.push(`A hook flagged this result: ${after.reason ?? "no reason given"}`);
    if (notes.length) text += `\n\n<hook-context>\n${notes.join("\n")}\n</hook-context>`;

    this.records.push({ thread: thread.id, tool: name, decision: "allow", ok: output.ok, durationMs: Date.now() - started });
    return output.ok ? { status: "success", data: text } : { status: "error", message: text, data: text };
  }
}
