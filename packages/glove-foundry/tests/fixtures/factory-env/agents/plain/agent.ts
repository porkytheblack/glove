import { fileURLToPath } from "node:url";
import { loadFactory } from "../../../../../src/factories/index.js";
import { defineAgent } from "../../../../../src/index.js";
import model from "../../../factories/lib/model.js";
import readEnv from "../support/tools/read-env.tool.js";

const support = await loadFactory(fileURLToPath(new URL("../support/factory.yaml", import.meta.url)), { env: { DESK_URL: "https://in-code.test" } });

export default defineAgent({
  description: "An agent in code",
  model,
  systemPrompt: "Plain.",
  tools: [readEnv],
  durableSubagents: { helper: { agent: await support.agent("second") } },
});
