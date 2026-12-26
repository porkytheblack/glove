import type { Conversation, FoundryApproval, FoundryEvent, FoundryResult } from "glove-foundry";
import type { Engine } from "./engine.js";

export type Mode = "build" | "plan";

export interface ToolStart {
  readonly uid?: string;
  readonly name: string;
  readonly input: unknown;
}

export interface ToolEnd {
  readonly uid?: string;
  readonly name: string;
  readonly status: "success" | "error" | "aborted";
  readonly message?: string;
  readonly data?: unknown;
}

/** What a surface (the terminal, a test) does as a turn unfolds. */
export interface TurnHandlers {
  onText?(delta: string): void;
  onToolStart?(tool: ToolStart): void;
  onToolEnd?(tool: ToolEnd): void;
  onCompaction?(): void;
  /** A tool call waits for the person. Resolve with their decision. */
  onApproval(approval: FoundryApproval): Promise<"approve" | "deny">;
}

export interface TurnResult {
  readonly runId: string;
  readonly status: "completed" | "failed" | "cancelled" | "suspended";
  readonly text: string;
  readonly error?: string;
}

/** Sessions are Foundry conversations on the project's instance, newest first. */
export async function listSessions(engine: Engine): Promise<ReadonlyArray<Conversation>> {
  const conversations = await engine.runtime.listConversations(engine.project.id);
  return [...conversations].sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt));
}

export async function newSession(engine: Engine, title?: string): Promise<Conversation> {
  return engine.runtime.createConversation(engine.project.id, title ? { title } : {});
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function record(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
}

/**
 * Sends one message and follows its run to the end: streams text and tool
 * events from Foundry's event stream, puts each approval to the person, and
 * cancels the run if `signal` aborts.
 */
export async function runTurn(
  engine: Engine,
  conversationId: string,
  text: string,
  mode: Mode,
  handlers: TurnHandlers,
  signal?: AbortSignal,
  extraContext: Readonly<Record<string, unknown>> = {},
): Promise<TurnResult> {
  const { runtime } = engine;
  let runId: string | undefined;
  const early: FoundryEvent[] = [];
  let reply = "";

  const handle = (event: FoundryEvent) => {
    const data = record(event.data);
    // What the agent itself reports arrives as `agent.<glove event>`.
    const type = event.type.startsWith("agent.") ? event.type.slice("agent.".length) : event.type;
    switch (type) {
      case "text_delta":
        if (typeof data.text === "string") {
          reply += data.text;
          handlers.onText?.(data.text);
        }
        break;
      case "tool_use":
        handlers.onToolStart?.({ uid: data.uid as string | undefined, name: String(data.name ?? data.tool_name ?? "tool"), input: data.input ?? data.input_args });
        break;
      case "tool_use_result": {
        const result = record(data.result);
        handlers.onToolEnd?.({
          uid: (data.uid ?? data.call_uid) as string | undefined,
          name: String(data.name ?? data.tool_name ?? "tool"),
          status: (result.status as ToolEnd["status"]) ?? "success",
          message: result.message as string | undefined,
          data: result.data,
        });
        break;
      }
      case "compaction_start":
        handlers.onCompaction?.();
        break;
      case "model_response_complete":
        // A tool step starts a fresh stretch of text.
        reply = "";
        break;
    }
  };

  const unsubscribe = runtime.observability.subscribe((event) => {
    if (!event.runId) return;
    if (runId === undefined) early.push(event);
    else if (event.runId === runId) handle(event);
  });

  try {
    const run = await runtime.send(engine.project.id, conversationId, text, { context: { ...extraContext, mode } });
    runId = run.id;
    for (const event of early.splice(0)) if (event.runId === runId) handle(event);

    const onAbort = () => void runtime.cancel(run.id);
    signal?.addEventListener("abort", onAbort, { once: true });
    const asked = new Set<string>();
    try {
      for (;;) {
        for (const approval of await runtime.listApprovals({ runId: run.id, status: "pending" })) {
          if (asked.has(approval.id)) continue;
          asked.add(approval.id);
          const decision = signal?.aborted ? "deny" : await handlers.onApproval(approval);
          await runtime.resolveApproval(approval.id, decision);
        }
        const current = await runtime.getRun<FoundryResult>(run.id);
        if (current && (current.status === "completed" || current.status === "failed" || current.status === "cancelled")) {
          const output = current.output;
          if (current.status === "completed" && output?.status === "suspended") {
            return { runId: run.id, status: "suspended", text: reply };
          }
          const value = output?.value;
          const final = typeof value === "string" ? value : reply;
          return { runId: run.id, status: current.status, text: final, ...(current.error ? { error: current.error } : {}) };
        }
        await sleep(100);
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  } finally {
    unsubscribe();
  }
}
