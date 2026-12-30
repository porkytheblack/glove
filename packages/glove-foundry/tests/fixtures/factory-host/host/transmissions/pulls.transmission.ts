import { Effect, Schema } from "effect";
import { defineTransmission } from "../../../../../src/index.js";
import isUrgent from "../predicates/is-urgent.predicate.js";

export default defineTransmission({
  name: "Pull requests",
  description: "Pull requests as they are opened",
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Struct({ title: Schema.String }),
    predicates: [isUrgent],
    serialize: ({ title }: { title: string }) => Effect.sync(() => `${title}, as ${process.env.SEARCH_KEY} says`),
  },
});
