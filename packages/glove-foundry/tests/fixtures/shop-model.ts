import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Message, ModelAdapter, ModelPromptResult, PromptRequest } from "glove-core";

/** Without the escaping of an event, of the transmission inside it, and of what a note quotes. */
const unescape = (text: string) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&").replaceAll('\\"', '"');

const reply = (message: Message): ModelPromptResult => ({ messages: [message], tokens_in: 1, tokens_out: 1 });

/**
 * Does what the last thing it was told says, wherever in the text that stands:
 * `[[tool {"input": 1}]]` calls a tool, `[[say …]]` says something, and with
 * neither it repeats what it heard. While there is a file `fail`, it fails and
 * takes the file away.
 */
export class ShopModel implements ModelAdapter {
  readonly name = "shop-fixture";
  setSystemPrompt(): void {}
  async prompt({ messages }: PromptRequest): Promise<ModelPromptResult> {
    const fail = join(process.env.FOUNDRY_TEST_SHOP_DIR!, "fail");
    if (existsSync(fail)) { rmSync(fail); throw new Error("The model is away."); }
    const last = [...messages].reverse().find(({ framework_context: context }) => !context || context === "event" || context === "host")!;
    if (last.tool_results?.length) return reply({ sender: "agent", text: `did: ${JSON.stringify(last.tool_results.map(({ result }) => result))}` });
    const heard = unescape(unescape(last.text));
    const said = /\[\[say ([\s\S]*?)\]\]/.exec(heard);
    if (said) return reply({ sender: "agent", text: said[1]! });
    const calls = [...heard.matchAll(/\[\[(\w+) (\{[\s\S]*?\})\]\]/g)];
    if (!calls.length) return reply({ sender: "agent", text: `heard: ${heard}` });
    return reply({ sender: "agent", text: "", tool_calls: calls.map(([, tool_name, input], index) => ({ tool_name: tool_name!, input_args: JSON.parse(input!), id: `call-${Date.now()}-${index}` })) });
  }
}
