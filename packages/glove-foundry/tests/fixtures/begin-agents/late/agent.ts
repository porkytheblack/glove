import { defineAgent, defineSchedule } from "../../../../src/index.js";
import { FoundryEchoModel } from "../../echo-model.js";

export default defineAgent({
  description: "Works out what it does by itself in each run",
  model: () => new FoundryEchoModel(),
  systemPrompt: "Work.",
  schedules: (_agent, { conversationId }) => [defineSchedule({ name: "round", timing: { kind: "every", interval: "1h" }, message: `Go round for ${conversationId}.` })],
});
