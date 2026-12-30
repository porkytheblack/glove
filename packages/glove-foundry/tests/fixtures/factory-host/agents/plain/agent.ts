import { defineAgent } from "../../../../../src/index.js";
import model from "../../../factories/lib/model.js";
import search from "../../host/tools/search-web.tool.js";

export default defineAgent({ description: "An agent in code", model, systemPrompt: "Plain.", tools: [search] });
