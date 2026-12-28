import { z } from "zod";

export default {
  name: "find_ticket",
  description: "Find a ticket",
  inputSchema: z.object({ id: z.string() }),
  async do({ id }: { id: string }) { return { status: "success" as const, data: { id, state: "open" } }; },
};
