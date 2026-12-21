import { composeAgent, defineAgent } from "glove-foundry";
import { FileStore } from "../../lib/file-store.js";
import { model } from "../../lib/model.js";
import tickets from "./apps/tickets.app.js";

/**
 * One definition for Acme's support desk and for every child it sends to a
 * customer. The tools are the helpdesk app's, from its MCP server; what a
 * child may do with them is data on the child, not code here.
 */
export default defineAgent({
  description: "Acme's support desk",
  systemPrompt: [
    "You work Acme's support desk.",
    "Use the helpdesk tools. Never promise a refund you cannot give.",
  ].join("\n"),
  components: composeAgent(tickets),
  model: () => model(),
  store: ({ conversationId }) => new FileStore(conversationId),
});
