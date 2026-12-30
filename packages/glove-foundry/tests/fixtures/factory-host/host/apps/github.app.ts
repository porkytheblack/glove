import { Effect } from "effect";
import { z } from "zod";
import { defineApp } from "../../../../../src/index.js";
import pulls from "../transmissions/pulls.transmission.js";

export default defineApp({
  description: "Repositories and their pull requests",
  config: z.object({ repo: z.string().default("acme/shop") }),
  inbound: [pulls],
  install: (context) => Effect.succeed({
    tools: [{
      name: "list_pulls",
      description: "List the open pull requests",
      inputSchema: z.object({}),
      async do() {
        const session = context.withAccountSession ? await Effect.runPromise(context.withAccountSession("list", (one) => Effect.succeed(one))) : "nobody";
        return { status: "success" as const, data: { config: context.installation.config, session, key: process.env.SEARCH_KEY } };
      },
    }],
  }),
});
