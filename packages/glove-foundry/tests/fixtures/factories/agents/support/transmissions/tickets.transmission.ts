import { Effect, Schema } from "effect";
import { defineTransmission } from "../../../../../../src/index.js";
import created from "../events/ticket-created.event.js";

export default defineTransmission({
  name: "Tickets",
  description: "Tickets as they come in",
  events: [created],
  inbound: { config: Schema.Struct({}), event: Schema.Struct({ text: Schema.String }), classify: () => Effect.succeed(created) },
});
