import { appendFileSync } from "node:fs";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

/** Each process appends what it did, so a test can read the order back. */
export function log(event: string, detail: Record<string, unknown> = {}): void {
  const file = process.env.FOUNDRY_TEST_DELEGATION_LOG;
  if (file) appendFileSync(file, `${JSON.stringify({ t: Date.now(), pid: process.pid, event, ...detail })}\n`);
}

type Call = { readonly call: string; readonly input: Record<string, unknown> };
type Step = { readonly say: string } | Call | { readonly calls: ReadonlyArray<Call> };

/** A model that answers from the last user message, or finishes after a tool result. */
export class ScriptedModel implements ModelAdapter {
  readonly name = "delegation-fixture";
  constructor(
    private readonly script: (last: string) => Step,
    private readonly afterTool: (result: string) => string = () => "done",
  ) {}
  setSystemPrompt(): void {}
  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    // Runtime context (the open-delegations list) rides at the tail; read past it.
    const last = [...request.messages].reverse().find((message) => !message.framework_context || message.framework_context === "event")!;
    if (last.tool_results?.length) {
      const result = JSON.stringify(last.tool_results[0]!.result);
      return reply({ sender: "agent", text: this.afterTool(result) });
    }
    const text = eventText(last);
    const step = this.script(text);
    if ("say" in step) return reply({ sender: "agent", text: step.say });
    const calls = "calls" in step ? step.calls : [step];
    return reply({
      sender: "agent",
      text: "",
      tool_calls: calls.map((item, index) => ({ tool_name: item.call, input_args: item.input, id: `call-${Date.now()}${index ? `-${index}` : ""}` })),
    });
  }
}

function reply(message: Message): ModelPromptResult {
  return { messages: [message], tokens_in: 1, tokens_out: 1 };
}

export function delegationIdIn(text: string): string {
  return /id="(delegation_[^"]+)"/.exec(text)?.[1] ?? "";
}

export function eventText(message: Message): string {
  if (message.framework_context !== "event") return message.text;
  // What another agent asks stands by itself, before anything else that happened.
  const [asked = ""] = message.text.split(/(?:^|\n\n)<events? /);
  const others = [...message.text.matchAll(/<event [^>]*>\n([\s\S]*?)\n<\/event>/g)].map((match) => match[1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  return [...(asked ? [asked] : []), ...others].join("\n\n");
}
