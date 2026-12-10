/**
 * What reaches the provider when `read` shows an image: Glove's real
 * adapters, with only the SDK client's create call replaced. No network.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createAdapter } from "glove-core/models/providers";
import { createLether } from "../src/index.js";
import { tempProject, tempState } from "./helpers.js";
import { png } from "./vision-helpers.js";

function project(): string {
  const root = tempProject({ "README.md": "# demo\n" });
  writeFileSync(join(root, "shot.png"), png(24, 16));
  return root;
}

test("OpenRouter: the tool result is a tool message of text, and the image follows it as an image_url data part", async () => {
  const adapter = createAdapter({ provider: "openrouter", model: "test/vision", apiKey: "test", stream: false });
  const sent: Array<Array<{ role: string; content: unknown; tool_call_id?: string }>> = [];
  let call = 0;
  (adapter as unknown as { client: unknown }).client = { chat: { completions: { create: async (params: { messages: Array<{ role: string; content: unknown }> }) => {
    sent.push(structuredClone(params.messages));
    call++;
    const message = call === 1
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "shot.png" }) } }] }
      : { role: "assistant", content: "A red rectangle." };
    return { choices: [{ message, finish_reason: call === 1 ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
  } } } };
  const agent = createLether({ root: project(), stateDir: tempState(), model: adapter, mode: "accept-edits", vision: true });
  const result = await agent.run("What is in shot.png?");
  assert.match(result.text, /red rectangle/);
  const second = sent[1]!;
  const tool = second.findIndex((message) => message.role === "tool");
  assert.ok(tool >= 0, "the read result went back as a tool message");
  assert.equal(typeof second[tool]!.content, "string");
  assert.match(second[tool]!.content as string, /shot\.png: PNG image, 24x16 px/);
  assert.doesNotMatch(second[tool]!.content as string, /base64/);
  const after = second.slice(tool + 1);
  assert.equal(after.length, 1, "one user message after the tool result");
  assert.equal(after[0]!.role, "user");
  const parts = after[0]!.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
  assert.ok(Array.isArray(parts));
  const images = parts.filter((part) => part.type === "image_url");
  assert.equal(images.length, 1);
  assert.ok(images[0]!.image_url!.url.startsWith("data:image/png;base64,iVBORw0KGgo"), images[0]!.image_url!.url.slice(0, 40));
  assert.ok(parts.some((part) => part.type === "text" && /img1: shot\.png/.test(part.text ?? "")));
  // The first request had no image.
  assert.ok(!JSON.stringify(sent[0]).includes("image_url"));
  await agent.dispose();
});

test("Anthropic: the image block joins the user turn that carries the tool_result", async () => {
  const adapter = createAdapter({ provider: "anthropic", model: "test-vision", apiKey: "test", stream: false });
  const sent: Array<Array<{ role: string; content: unknown }>> = [];
  let call = 0;
  (adapter as unknown as { client: unknown }).client = { messages: { create: async (params: { messages: Array<{ role: string; content: unknown }> }) => {
    sent.push(structuredClone(params.messages));
    call++;
    const content = call === 1
      ? [{ type: "tool_use", id: "toolu_1", name: "read", input: { path: "shot.png" } }]
      : [{ type: "text", text: "A red rectangle." }];
    return { content, stop_reason: call === 1 ? "tool_use" : "end_turn", usage: { input_tokens: 10, output_tokens: 5 } };
  } } };
  const agent = createLether({ root: project(), stateDir: tempState(), model: adapter, mode: "accept-edits", vision: true });
  await agent.run("What is in shot.png?");
  const last = sent[1]!.at(-1)!;
  assert.equal(last.role, "user");
  const blocks = last.content as Array<{ type: string; source?: { type: string; media_type: string; data: string }; content?: unknown }>;
  const result = blocks.findIndex((block) => block.type === "tool_result");
  const image = blocks.findIndex((block) => block.type === "image");
  assert.ok(result >= 0 && image > result, `tool_result then image: ${blocks.map((block) => block.type).join(",")}`);
  assert.equal(blocks[image]!.source!.type, "base64");
  assert.equal(blocks[image]!.source!.media_type, "image/png");
  assert.ok(blocks[image]!.source!.data.startsWith("iVBORw0KGgo"));
  await agent.dispose();
});
