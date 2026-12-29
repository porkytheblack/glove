import { defineAgent } from "../../../../../src/index.js";
import model from "../../../factories/lib/model.js";
import readEnv from "../support/tools/read-env.tool.js";

export default defineAgent({ description: "An agent in code", model, systemPrompt: "Plain.", tools: [readEnv] });
