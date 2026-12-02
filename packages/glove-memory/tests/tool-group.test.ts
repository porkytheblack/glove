/** Per-request include / filter on the use* helpers, composed with the fold-time `tools` selection. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Glove } from "glove-core/glove";
import type { ModelAdapter } from "glove-core/core";
import { MemorySchema } from "../src/core/schema";
import { InMemoryResourcesAdapter } from "../src/in-memory/resources";
import { useResourcesCurator } from "../src/tools/index";

const schema = new MemorySchema().defineResourceRoot({ path: "/notes" });

function recordingGlove() {
  const offered: string[][] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request) {
      offered.push((request.tools ?? []).map((tool) => tool.name).filter((name) => name.startsWith("glove_resources_")));
      return { messages: [{ sender: "agent", text: "Done" }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const glove = new Glove({ model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" } });
  return { glove, offered };
}

test("filter narrows the folded surface per request; tools still picks what is folded", async () => {
  const { glove, offered } = recordingGlove();
  let readOnly = true;
  useResourcesCurator(glove, new InMemoryResourcesAdapter({ schema }), {
    tools: { deny: ["remove"] },
    filter: (tools) => readOnly ? tools.filter((tool) => /_(ls|read|grep)$/.test(tool.name)) : tools,
  });
  const agent = glove.build();

  await agent.processRequest("Look around");
  assert.ok(offered[0].includes("glove_resources_read"));
  assert.ok(offered[0].every((name) => /_(ls|read|grep)$/.test(name)), `read-only surface, got ${offered[0].join(",")}`);

  readOnly = false;
  await agent.processRequest("Now write");
  assert.ok(offered[1].includes("glove_resources_write"));
  assert.ok(!offered[1].includes("glove_resources_remove"), "denied at fold time stays gone");
});

test("include is asked per definition", async () => {
  const { glove, offered } = recordingGlove();
  useResourcesCurator(glove, new InMemoryResourcesAdapter({ schema }), {
    include: (tool) => tool.name !== "glove_resources_write",
  });
  await glove.build().processRequest("Hi");
  assert.ok(!offered[0].includes("glove_resources_write"));
  assert.ok(offered[0].includes("glove_resources_read"));
});
