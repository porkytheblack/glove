import { Effect, Schema } from "effect";
import { defineTransmission } from "../../../../../../src/index.js";

export const seen = () => `${process.env.TONE ?? "none"} and ${process.env.SEARCH_KEY ?? "none"}`;

export default defineTransmission({
  name: "Pages",
  description: "Somebody is called",
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ text: Schema.String }),
    serialize: ({ text }: { text: string }) => Effect.sync(() => `${text}, written with ${seen()}`),
  },
});
