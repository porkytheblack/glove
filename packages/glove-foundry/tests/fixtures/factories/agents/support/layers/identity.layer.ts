import { Effect } from "effect";
import { z } from "zod";
import { defineLayer } from "../../../../../../src/index.js";

export default defineLayer({
  description: "Lets the agent look up its own id",
  config: z.object({ tool: z.string() }),
  setup: ({ glove, agentId, config }) => Effect.sync(() => {
    glove.fold({ name: config.tool, description: "Your own id", inputSchema: z.object({}), async do() { return { status: "success" as const, data: agentId }; } });
  }),
});
