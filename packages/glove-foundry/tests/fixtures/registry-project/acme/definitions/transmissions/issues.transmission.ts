import { Effect, Schema } from "effect";
import { defineTransmission } from "../../../../../../src/index.js";

export default defineTransmission({
  name: "Issues",
  description: "Issues as they are opened",
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ title: Schema.String }),
    serialize: ({ title }: { title: string }) => Effect.sync(() => `${title}, heard with ${process.env.ACME_KEY ?? "none"} and ${process.env.SEARCH_KEY ?? "none"}`),
  },
});
