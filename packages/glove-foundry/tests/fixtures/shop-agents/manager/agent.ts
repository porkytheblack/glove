import { join } from "node:path";
import { defineAgent } from "../../../../src/index.js";
import { FileStore } from "../../file-store.js";
import { ShopModel } from "../../shop-model.js";
import shopkeeper from "../shopkeeper/agent.js";

/** Has a worker of its own that keeps another shop. */
export default defineAgent({
  description: "Runs a shop with a branch",
  durableSubagents: { branch: { agent: shopkeeper, inherit: { context: true }, cleanup: async () => {} } },
  store: ({ conversationId }) => new FileStore(join(process.env.FOUNDRY_TEST_SHOP_DIR!, "transcripts"), conversationId),
  model: () => new ShopModel(),
  systemPrompt: "Fixture manager",
});
