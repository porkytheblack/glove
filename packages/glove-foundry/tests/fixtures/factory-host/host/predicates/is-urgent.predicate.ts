import { Effect } from "effect";
import { defineTransmissionPredicate } from "../../../../../src/index.js";

export default defineTransmissionPredicate({
  description: "Whether the title says that it is urgent, and the host's key is there to tell",
  match: ({ title }: { title: string }) => Effect.sync(() => process.env.SEARCH_KEY !== undefined && title.includes("urgent")),
});
