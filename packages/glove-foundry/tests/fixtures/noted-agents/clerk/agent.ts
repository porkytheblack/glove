import { defineAgent } from "../../../../src/index.js";
import { ScriptedModel } from "../../delegation-scripted.js";
import { FileStore } from "../../file-store.js";

/** Adds to whatever it is sent before the model reads it, as a definition's own `run` may. */
export default defineAgent({
  description: "Adds the day to what it is sent",
  store: ({ conversationId }) => new FileStore(process.env.FOUNDRY_TEST_APPROVAL_DIR!, conversationId),
  model: () => new ScriptedModel(() => ({ say: "ok" })),
  systemPrompt: "Fixture clerk",
  run: (_agent, ctx) => ctx.defaultRun(`${ctx.messageText}\n(It is Monday.)`),
});
