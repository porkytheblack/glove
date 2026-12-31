import { z } from "zod";

const whenLoaded = [process.env.SEARCH_KEY ?? "none", process.env.ACME_KEY ?? "none", process.env.TONE ?? "none"];

export default {
  name: "translate",
  description: "Translate a text",
  inputSchema: z.object({}),
  async do() {
    return { status: "success" as const, data: { from: "the package", whenLoaded, now: [process.env.SEARCH_KEY ?? "none", process.env.ACME_KEY ?? "none", process.env.TONE ?? "none"] } };
  },
};
