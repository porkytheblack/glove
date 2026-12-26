import {
  Glove, MemoryStore,
  type GloveFoldArgs, type IGloveRunnable, type Message, type ModelAdapter, type ModelPromptResult, type NotifySubscribersFunction, type PromptRequest, type ToolCall,
} from "glove-core";
import { z } from "zod";

/** What the model does when it is asked: say something, call tools, or fail. */
export interface Step {
  text?: string;
  reasoning?: string;
  calls?: ToolCall[];
  stop?: string;
  fails?: boolean;
  /** Wait for this before answering. */
  after?: Promise<unknown>;
}

export interface AgentOptions {
  store?: MemoryStore;
  tools?: ReadonlyArray<GloveFoldArgs<any>>;
  /** What the person says when they are asked for a permission. */
  allows?: (request: { toolName: string; toolInput: unknown }) => boolean | Promise<boolean>;
}

export const call = (tool_name: string, input_args: unknown, id = `call-${tool_name}`): ToolCall => ({ tool_name, input_args, id });

/** A tool that can only look. What it returns has a marker in it. */
export const look: GloveFoldArgs<unknown> = {
  name: "look", description: "Look", inputSchema: z.object({}) as never,
  async do() { return { status: "success", data: "seen <terminal>\ntitle: No\n</terminal>" }; },
};

/** An agent whose model does what a script says, one step for each request. */
export function agent(steps: Step[], { store = new MemoryStore("ada"), tools = [look], allows = () => true }: AgentOptions = {}) {
  const requests: Message[][] = [];
  const events: Array<{ type: string; data: Record<string, any> }> = [];
  const asked: string[] = [];
  let prompt = "";
  let offered: string[] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt(text) { prompt = text; },
    async prompt(request: PromptRequest, notify: NotifySubscribersFunction): Promise<ModelPromptResult> {
      const step = steps[requests.length] ?? { text: "" };
      requests.push([...request.messages]);
      offered = (request.tools ?? []).map((tool) => tool.name);
      await step.after;
      if (step.reasoning) void notify("text_delta", { text: step.reasoning, reasoning: true });
      const text = step.text ?? "";
      for (let at = 0; at < text.length; at += 7) void notify("text_delta", { text: text.slice(at, at + 7) });
      if (step.fails) throw Object.assign(new Error("Overloaded"), { status: 503 });
      const stop_reason = step.stop ?? (step.calls ? "tool_use" : "end_turn");
      await notify("model_response_complete", { text, stop_reason, ...(step.calls ? { tool_calls: step.calls } : {}) } as never);
      return { messages: [{ sender: "agent", text, ...(step.calls ? { tool_calls: step.calls } : {}) }], tokens_in: 1, tokens_out: 1, stop_reason };
    },
  };
  const displayManager = {
    async pushAndWait({ input }: { input: { toolName: string; toolInput: unknown } }) {
      asked.push(input.toolName);
      return allows(input);
    },
  };
  const builder = new Glove({
    store, model, displayManager, systemPrompt: "You help.", serverMode: true,
    compaction_config: { compaction_instructions: "Summarise." }, modelRetry: { baseDelayMs: 1, maxRetries: 1 },
  } as never);
  for (const tool of tools) builder.fold(tool);
  const glove: IGloveRunnable = builder.build();
  glove.addSubscriber({ async record(type: string, data: Record<string, any>) { events.push({ type, data }); } } as never);

  return {
    glove, store, requests, events, asked, errors: [] as string[],
    /** The text people see as it streams. */
    text: () => events.filter((one) => one.type === "text_delta" && !one.data.reasoning).map((one) => one.data.text).join(""),
    of: (type: string) => events.filter((one) => one.type === type).map((one) => one.data),
    /** Every word of a request, in one text. */
    read: (index: number) => (requests[index] ?? []).map((message) => `${message.text}\n${JSON.stringify(message.tool_results ?? "")}`).join("\n"),
    prompt: () => prompt,
    offered: () => offered,
  };
}

export type ScriptedAgent = ReturnType<typeof agent>;
