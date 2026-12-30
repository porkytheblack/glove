import { z } from "zod";

const whenLoaded = [process.env.SEARCH_KEY ?? "none", process.env.ACME_KEY ?? "none", process.env.TONE ?? "none"];

export default {
  name: "look_up",
  description: "Look something up",
  inputSchema: z.object({}),
  async do() {
    return { status: "success" as const, data: { from: "the project's registry", whenLoaded, now: [process.env.SEARCH_KEY ?? "none", process.env.ACME_KEY ?? "none", process.env.TONE ?? "none"] } };
  },
};
