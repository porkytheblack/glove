/** mountWorkingEnvironment's structural include / filter work on a real Glove. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Glove } from "glove-core/glove";
import type { ModelAdapter } from "glove-core/core";
import { createWorkingEnvironment, mountWorkingEnvironment } from "../src/index";

function recordingGlove() {
  const offered: string[][] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request) {
      offered.push((request.tools ?? []).map((tool) => tool.name).filter((name) => !name.startsWith("glove_")));
      return { messages: [{ sender: "agent", text: "Done" }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const glove = new Glove({ model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" } }).build();
  return { glove, offered };
}

test("filter keeps the verbs it returns; include is asked per verb", async () => {
  const env = await createWorkingEnvironment();
  const mutating = new Set(env.tools.filter((tool) => tool.mutates).map((tool) => tool.name));
  assert.ok(mutating.size > 0);

  const { glove, offered } = recordingGlove();
  mountWorkingEnvironment(glove, {
    env,
    prime: false,
    include: (tool) => tool.name !== "history",
    filter: (tools) => tools.filter((tool) => !mutating.has(tool.name)),
  });
  await glove.processRequest("Hi");

  assert.ok(offered[0].length > 0);
  assert.ok(offered[0].every((name) => !mutating.has(name)), `no mutating verb in ${offered[0].join(",")}`);
  assert.ok(!offered[0].includes("history"));
});

test("without include or filter every verb is offered", async () => {
  const env = await createWorkingEnvironment();
  const { glove, offered } = recordingGlove();
  mountWorkingEnvironment(glove, { env, prime: false });
  await glove.processRequest("Hi");
  assert.deepEqual(offered[0], env.tools.map((tool) => tool.name));
});
