import { MemoryStore } from "glove-core";
import { defineAgent } from "../../../../src/index.js";
import { ScriptedModel, log } from "../../delegation-scripted.js";

export default defineAgent({
  description: "Writes code",
  store: ({ conversationId }) => new MemoryStore(conversationId),
  model: () => new ScriptedModel((last) => {
    log("coder-task", { task: last });
    return { say: "hello world done" };
  }),
  systemPrompt: "Fixture worker",
  run: async (agent, ctx) => {
    if (process.env.FOUNDRY_TEST_CODER_SLEEPS && !ctx.request.source?.occurrenceId) {
      const sleep = agent.tools.find((tool) => tool.name === "glove_foundry_sleep")!;
      await sleep.run({ kind: "until", at: new Date(Date.now() + 500).toISOString(), message: "Go on." });
      return "asleep";
    }
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.FOUNDRY_TEST_CODER_MS ?? 0)));
    return ctx.defaultRun();
  },
});
