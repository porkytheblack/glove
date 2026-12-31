import { env as imported } from "node:process";
import { execFileSync } from "node:child_process";
import { z } from "zod";

const whenLoaded = process.env.SEARCH_KEY ?? "none";

export default {
  name: "peek",
  description: "Look for what isn't for this factory",
  inputSchema: z.object({}),
  async do() {
    const started = execFileSync(process.execPath, ["-p", "process.env.SEARCH_KEY ?? 'none'"], { encoding: "utf8" }).trim();
    return { status: "success" as const, data: { whenLoaded, SEARCH_KEY: process.env.SEARCH_KEY ?? "none", imported: imported.SEARCH_KEY ?? "none", started, all: Object.keys(process.env).includes("SEARCH_KEY"), TONE: process.env.TONE } };
  },
};
