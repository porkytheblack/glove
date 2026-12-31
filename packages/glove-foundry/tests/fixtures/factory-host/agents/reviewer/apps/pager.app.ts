import { Effect } from "effect";
import { defineApp, defineConnection } from "../../../../../../src/index.js";
import pages, { seen } from "../transmissions/pages.transmission.js";

export default defineApp({
  description: "A pager of the factory's own, which listens for as long as it is installed",
  inbound: [pages],
  connections: [defineConnection({
    id: "pager-listener",
    description: "Listens",
    transmissions: [pages],
    connect: ({ ready, receive, routes }) => Effect.gen(function* () {
      yield* ready();
      yield* Effect.sleep("50 millis");
      for (const route of routes) yield* receive({ route, eventId: "page-1", threadKey: "page", raw: { text: `Heard with ${seen()}` } });
      yield* Effect.never;
    }),
  })],
});
