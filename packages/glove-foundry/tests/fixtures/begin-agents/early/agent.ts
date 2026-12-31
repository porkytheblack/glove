import { defineAgent, defineSchedule } from "../../../../src/index.js";
import { FoundryEchoModel } from "../../echo-model.js";

export default defineAgent({
  description: "Says what it does by itself in plain values",
  model: () => new FoundryEchoModel(),
  systemPrompt: "Work.",
  schedules: [defineSchedule({ name: "round", timing: { kind: "every", interval: "1h" }, message: "Go round." })],
});
