import { Effect } from "effect";
import { z } from "zod";
import { defineApp } from "../../../../../../src/index.js";
import issues from "../transmissions/issues.transmission.js";

export default defineApp({
  description: "Issues of a project",
  config: z.object({ project: z.string() }),
  inbound: [issues],
  install: (context) => Effect.sync(() => ({
    tools: [{
      name: "list_issues",
      description: `List issues, installed with ${process.env.ACME_KEY ?? "none"}`,
      inputSchema: z.object({}),
      async do() {
        const session = context.withAccountSession ? await Effect.runPromise(context.withAccountSession("list", (one) => Effect.succeed(one))) : "nobody";
        return { status: "success" as const, data: { config: context.installation.config, session, now: [process.env.ACME_KEY ?? "none", process.env.SEARCH_KEY ?? "none"] } };
      },
    }],
  })),
});
