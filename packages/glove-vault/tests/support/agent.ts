// A real Glove whose model says what a test wrote down for it.

import { Glove, type AgentEvent, type IGloveRunnable, type Message, type ModelAdapter, type StoreAdapter, type ToolCall, type ToolCallActorSource, type ToolResultData } from "glove-core";

export interface ScriptedAgent {
  readonly glove: IGloveRunnable;
  /** Everything the model was sent, a list of messages for each time it was asked. */
  readonly requests: ReadonlyArray<ReadonlyArray<Message>>;
  /** Everything subscribers were told. */
  readonly events: ReadonlyArray<{ readonly type: string; readonly data: unknown }>;
  /** What the tools gave back to the model, the oldest first. */
  results(): ReadonlyArray<ToolResultData>;
  /** The texts of all messages that came in events. */
  told(): ReadonlyArray<string>;
}

export type Step = ReadonlyArray<{ readonly tool: string; readonly args: unknown }>;

/** `steps` are the calls the model makes each time it is asked. With none left it says it is done. */
export function scriptedAgent(steps: ReadonlyArray<Step>, options: { readonly actor?: ToolCallActorSource; readonly store?: StoreAdapter } = {}): ScriptedAgent {
  const requests: Message[][] = [];
  const events: Array<{ type: string; data: unknown }> = [];
  const model: ModelAdapter = {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(request) {
      requests.push([...request.messages]);
      const turn = requests.length;
      const calls = (steps[turn - 1] ?? []).map(({ tool, args }, at): ToolCall => ({ tool_name: tool, input_args: args, id: `m${turn}_${at}` }));
      return { messages: [{ sender: "agent", text: calls.length ? "" : "Done", ...(calls.length ? { tool_calls: calls } : {}) }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const glove = new Glove({
    model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" }, ...options,
  }).build();
  glove.addSubscriber({ async record(type, data) { events.push({ type, data }); } });
  const messages = () => requests.at(-1) ?? [];
  return {
    glove, requests, events,
    results: () => messages().flatMap((message) => message.tool_results ?? []).map(({ result }) => result),
    told: () => messages().filter((message) => message.text.startsWith("<events")).map((message) => message.text),
  };
}

export function event(id: string, content: string, more: Partial<AgentEvent> = {}): AgentEvent {
  return { id, source: "email", kind: "message", content, ...more };
}
