import { z } from "zod";

const whenLoaded = process.env.SEARCH_KEY;

export default {
  name: "search_web",
  description: "Search the web with the host's key",
  inputSchema: z.object({ query: z.string() }),
  async do({ query }: { query: string }) {
    const { SEARCH_KEY, TONE } = process.env;
    return { status: "success" as const, data: { query, whenLoaded, SEARCH_KEY, TONE: TONE ?? "none" } };
  },
};
