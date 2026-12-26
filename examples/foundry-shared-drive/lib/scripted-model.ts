import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

/** One move: say something, or call a tool. */
export type Step = { readonly say: string } | { readonly call: string; readonly input: Record<string, unknown> };

/** What a script sees besides the words it was sent. */
export interface ScriptContext {
  /** The tools this request offered: what the instance may use right now. */
  readonly offered: ReadonlyArray<string>;
  /** Whether the run was shown reports from a child. */
  readonly reports: boolean;
  /** The memory profiles this run was given, by id, from the `<memory profile>` context they add. */
  readonly memory: ReadonlyArray<string>;
  /** The system prompt the run was set up with: the agent's own, then Foundry's guidance and the child's instructions. */
  readonly system: string;
}

/**
 * A model that does exactly what its script says, so `pnpm verify` runs with
 * no API key and the same way every time. It stands in for the language
 * model only: everything it asks for still goes through Foundry, which
 * decides what is offered, refused, redacted and reported.
 *
 * After a tool runs it answers with the results as JSON, which the verify
 * script reads back from the run's output.
 */
export class ScriptedModel implements ModelAdapter {
  readonly name = "scripted";

  constructor(private readonly script: (text: string, context: ScriptContext) => Step) {}

  private system = "";

  setSystemPrompt(prompt: string): void {
    this.system = prompt;
  }

  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    const last = [...request.messages].reverse().find((message) => !message.framework_context || message.framework_context === "event")!;
    if (last.tool_results?.length) {
      const results = last.tool_results.map((item) => ({ tool: item.tool_name, ...item.result }));
      return reply({ sender: "agent", text: JSON.stringify(results) });
    }
    const step = this.script(textOf(last), {
      offered: (request.tools ?? []).map((tool) => tool.name),
      reports: request.messages.some((message) => message.text.includes("<reports ")),
      memory: [...new Set(request.messages.flatMap((message) => [...message.text.matchAll(/<memory profile="([^"]+)">/g)].map((match) => match[1]!)))].sort(),
      system: this.system,
    });
    if ("say" in step) return reply({ sender: "agent", text: step.say });
    return reply({ sender: "agent", text: "", tool_calls: [{ id: `call_${Date.now()}`, tool_name: step.call, input_args: step.input }] });
  }
}

/** The words a message carries: its text, or the events delivered in it. */
export function textOf(message: Message): string {
  if (message.framework_context !== "event") return message.text;
  return [...message.text.matchAll(/<event [^>]*>\n([\s\S]*?)\n<\/event>/g)]
    .map((match) => match[1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&"))
    .join("\n\n");
}

function reply(message: Message): ModelPromptResult {
  return { messages: [message], tokens_in: 1, tokens_out: 1 };
}
