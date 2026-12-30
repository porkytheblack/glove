import { existsSync } from "node:fs";
import { MemoryStore } from "glove-core";
import { defineAgent } from "../../../../src/index.js";
import { ScriptedModel, log } from "../../mesh-scripted.js";

// Not on the mesh itself: its final reply still goes back to whoever asked.
export default defineAgent({
  description: "Writes code",
  store: ({ conversationId }) => new MemoryStore(conversationId),
  model: () => new ScriptedModel((last) => {
    log("coder-task", { task: last });
    return { say: "hello world done" };
  }),
  systemPrompt: "Fixture worker",
  run: async (_agent, ctx) => {
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.FOUNDRY_TEST_CODER_MS ?? 0)));
    while (existsSync(`${process.env.FOUNDRY_TEST_MESH_LOG}.hold`)) await new Promise((resolve) => setTimeout(resolve, 20));
    return ctx.defaultRun();
  },
});
