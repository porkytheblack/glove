import { appendFileSync } from "node:fs";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

/** Each process appends what it did, so a test can read the order back. */
export function log(event: string, detail: Record<string, unknown> = {}): void {
  const file = process.env.FOUNDRY_TEST_MESH_LOG;
  if (file) appendFileSync(file, `${JSON.stringify({ t: Date.now(), pid: process.pid, event, ...detail })}\n`);
}

type Step =
  | { readonly say: string }
  | { readonly call: string; readonly input: Record<string, unknown> };

/** A model that answers from the last user message, or finishes after a tool result. */
export class ScriptedModel implements ModelAdapter {
  readonly name = "mesh-fixture";
  constructor(
    private readonly script: (last: string) => Step,
    private readonly afterTool: (result: string) => string = () => "done",
  ) {}
  setSystemPrompt(): void {}
  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    // Runtime context (open threads) rides at the tail; read past it, but not past events.
    const last = [...request.messages].reverse().find((message) => !message.framework_context || message.framework_context === "event")!;
    if (last.tool_results?.length) {
      const result = JSON.stringify(last.tool_results[0]!.result);
      return reply({ sender: "agent", text: this.afterTool(result) });
    }
    const text = eventText(last);
    const step = this.script(text);
    if ("say" in step) return reply({ sender: "agent", text: step.say });
    return reply({
      sender: "agent",
      text: "",
      tool_calls: [{ tool_name: step.call, input_args: step.input, id: `call-${Date.now()}` }],
    });
  }
}

function reply(message: Message): ModelPromptResult {
  return { messages: [message], tokens_in: 1, tokens_out: 1 };
}

/** An attribute of the first <mesh-message> in a text. */
export function meshAttribute(text: string, name: string): string {
  return new RegExp(`<mesh-message[^>]* ${name}="([^"]*)"`).exec(text)?.[1] ?? "";
}

/** The body of the first <mesh-message> in a text. */
export function meshBody(text: string): string {
  return /<mesh-message[^>]*>\n([\s\S]*?)\n<\/mesh-message>/.exec(text)?.[1] ?? "";
}

export function eventText(message: Message): string {
  if (message.framework_context !== "event") return message.text;
  // What another agent asks stands by itself, before anything else that happened.
  const [asked = ""] = message.text.split(/(?:^|\n\n)<events? /);
  const others = [...message.text.matchAll(/<event [^>]*>\n([\s\S]*?)\n<\/event>/g)].map((match) => match[1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  return [...(asked ? [asked] : []), ...others].join("\n\n");
}
