import { existsSync, writeFileSync } from "node:fs";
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

// What many modules have: something that keeps the process.
if (process.env.FOUNDRY_TEST_HOLDS) setInterval(() => {}, 1_000);
// An error tracker listens for these errors too, and sends them somewhere.
if (process.env.FOUNDRY_TEST_TRACKS) process.on("uncaughtException", (error) => { setTimeout(() => writeFileSync(file("tracked"), error.message), 50); });
if (process.argv[1]?.includes("execution-daemon")) setInterval(() => { if (existsSync(file("end-daemon"))) process.exit(7); }, 20).unref();

export default defineAgent({
  description: "Has a connection, and a timer that its module started",
  components: composeAgent(mailbox),
  installations: [install(mailbox)],
  playbooks: () => [readMail],
  store: ({ conversationId }) => new MemoryStore(conversationId),
  run: async (_agent, ctx) => {
    if (!ctx.messageText.startsWith("stay")) return "done";
    writeFileSync(file("staying"), String(process.pid));
    if (ctx.messageText === "stay busy") for (;;);
    // It doesn't heed that it is told to stop.
    await new Promise((done) => setTimeout(done, 60_000));
  },
});
