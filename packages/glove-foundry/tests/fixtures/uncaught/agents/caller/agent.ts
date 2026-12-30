import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore } from "glove-core";
import { install } from "../../../../../src/capabilities.js";
import { composeAgent } from "../../../../../src/composition.js";
import { defineAgent } from "../../../../../src/index.js";
import { mailbox, readMail } from "../../mail.js";

const file = (name: string): string => join(process.env.FOUNDRY_TEST_DIR!, name);
if (existsSync(file("break-start"))) setTimeout(() => { throw new Error("broke while Foundry started"); }, 0);
// Every process that loads this module has the timer: the server, the daemon and each run.
const watching = setInterval(() => {
  if (!existsSync(file("break-module"))) return;
  clearInterval(watching);
  throw new Error("a timer at the top of agent.ts");
}, 20).unref();

export default defineAgent({
  description: "Has a connection, and a timer that its module started",
  components: composeAgent(mailbox),
  installations: [install(mailbox)],
  playbooks: () => [readMail],
  store: ({ conversationId }) => new MemoryStore(conversationId),
  run: async () => "done",
});
