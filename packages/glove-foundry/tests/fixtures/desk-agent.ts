// An agent that has an app, whose definition a test puts in a file of its own
// and renames.
import { MemoryStore } from "glove-core";
import { Effect, Schema } from "effect";
import { composeAgent, composePlaybook, defineAgent, defineAgentApplication, defineInboundRoute, definePlaybookAction, defineTransmission, defineTransmissionEvent } from "../../src/index.js";
import { FoundryEchoModel } from "./echo-model.js";

const created = defineTransmissionEvent({ id: "created", direction: "inbound" });
const tickets = defineTransmission({
  id: "tickets", name: "Tickets", description: "New tickets", events: [created],
  inbound: { config: Schema.Struct({}), event: Schema.Struct({ text: Schema.String }), classify: () => Effect.succeed(created) },
});
export const desk = defineAgentApplication({ id: "desk", description: "The desk", inbound: [tickets] });
export const route = defineInboundRoute({ id: "tickets", transmission: tickets, visibility: "workspace", enabled: true, config: {} });
export const playbook = composePlaybook({
  name: "answer", transmission: tickets, match: { event: created, routes: [route] },
  directives: [{ action: definePlaybookAction({ id: "answer" }), instruction: "Answer it." }], applications: [desk],
});

export default defineAgent({
  description: "Answers",
  store: ({ conversationId }) => new MemoryStore(`desk-agent:${conversationId}`),
  model: () => new FoundryEchoModel(),
  systemPrompt: "Answer.",
  components: composeAgent(desk),
});
