import { defineAgent } from "../../../../../src/index.js";
import model from "../../../factories/lib/model.js";
import greet from "./tools/greet.tool.js";

export default defineAgent({ description: "Helps customers", model, systemPrompt: "Help.", tools: [greet] });
