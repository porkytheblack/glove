import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

/** Says what it was given. A message such as `call add_note {"text":"hi"}` makes it call that tool first. */
class Mirror implements ModelAdapter {
  readonly name = "mirror";
  private system = "";

  setSystemPrompt(prompt: string): void { this.system = prompt; }

  async prompt({ messages, tools }: PromptRequest): Promise<ModelPromptResult> {
    const last = [...messages].reverse().find((message) => !message.framework_context) ?? messages.at(-1)!;
    const call = last.tool_results ? undefined : /^call (\w+) (.*)$/s.exec(last.text);
    const message: Message = call
      ? { sender: "agent", text: "", tool_calls: [{ tool_name: call[1]!, input_args: JSON.parse(call[2]!) as unknown, id: `call-${Date.now()}` }] }
      : { sender: "agent", text: JSON.stringify({ system: this.system, tools: tools?.map(({ name }) => name), result: last.tool_results?.[0]?.result, ...(last.framework_context ? { event: last.text } : {}) }) };
    return { messages: [message], tokens_in: 1, tokens_out: 1 };
  }
}

export default () => new Mirror();
