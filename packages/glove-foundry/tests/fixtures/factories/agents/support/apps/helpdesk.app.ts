import { Effect } from "effect";
import { z } from "zod";
import { defineApp } from "../../../../../../src/index.js";
import tickets from "../transmissions/tickets.transmission.js";

export default defineApp({
  description: "Tickets of a helpdesk",
  config: z.object({ queue: z.enum(["billing", "general"]).default("general") }),
  inbound: [tickets],
  install: ({ installation }) => Effect.succeed({
    tools: [{ name: "read_queue", description: "Read the queue", inputSchema: z.object({}), async do() { return { status: "success" as const, data: installation.config }; } }],
  }),
});
