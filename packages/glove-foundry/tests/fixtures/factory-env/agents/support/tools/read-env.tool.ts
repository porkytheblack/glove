import { z } from "zod";

const toneWhenLoaded = process.env.TONE;

export default {
  name: "read_env",
  description: "Say what is in the environment",
  inputSchema: z.object({}),
  async do() {
    const { DESK_URL, TONE, TURNS, RESEARCH_KEY, GLOVE_FOUNDRY_FACTORIES } = process.env;
    const { toneOfApplication } = globalThis as { toneOfApplication?: string };
    return { status: "success" as const, data: { DESK_URL, TONE, TURNS, RESEARCH_KEY, GLOVE_FOUNDRY_FACTORIES, toneWhenLoaded, toneOfApplication } };
  },
};
