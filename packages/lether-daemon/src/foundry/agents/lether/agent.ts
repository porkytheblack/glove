import { defineAgent } from "glove-foundry";
import { ConversationFileStore } from "../../conversation-store.js";
import { daemonHome, runLetherTurn } from "../../run.js";

export default defineAgent({
  description: "Lether, a coding agent, on one checkout. Each conversation is a Lether session hosted by letherd; each message is a turn.",
  store: ({ conversationId }) => new ConversationFileStore(daemonHome(), conversationId),
  // The turn runs in letherd, not in this process: no Foundry built-in can act on it.
  builtins: { allow: [] },
  runTimeoutMs: 2 * 60 * 60 * 1000,
  run: (glove, ctx) => runLetherTurn(glove, ctx),
});
