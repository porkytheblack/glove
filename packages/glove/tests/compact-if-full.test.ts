import assert from "node:assert/strict";
import { it } from "node:test";
import type { ModelAdapter } from "../src/core";
import { Glove } from "../src/glove";
import { Displaymanager } from "../src/display-manager";
import { MemoryStore } from "../src/index";

it("compactIfFull compacts only when the latest request reached the limit", async () => {
  let tokens = 10;
  let summaries = 0;
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt({ messages }) {
      const summary = messages.at(-1)?.is_compaction_request === true;
      if (summary) summaries++;
      return { messages: [{ sender: "agent", text: summary ? "the summary" : "ok" }], tokens_in: tokens, tokens_out: 0 };
    },
  };
  const store = new MemoryStore("compact-if-full");
  const agent = new Glove({
    store, model, displayManager: new Displaymanager(), systemPrompt: "", serverMode: true,
    compaction_config: { compaction_instructions: "summarise", compaction_context_limit: 100 },
  }).build();

  await agent.processRequest("one");
  await agent.compactIfFull?.();
  assert.equal(summaries, 0);

  tokens = 100;
  await agent.processRequest("two");
  await agent.compactIfFull?.();
  assert.equal(summaries, 1);
  assert.ok((await store.getMessages()).some((m) => m.is_compaction));
});
