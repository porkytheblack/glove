import { existsSync } from "node:fs";
import { exit } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { threadId } from "node:worker_threads";
import { defineAgent } from "../../../../src/index.js";

let runsHere = 0;

// What a library does for everyone who uses it, such as a check of its connections.
let failing = "";
setInterval(() => {
  const message = failing;
  failing = "";
  if (message) throw new Error(message);
}, 10).unref();

/** Does what the first word of its message says. */
export default defineAgent({
  description: "Misbehaves on request",
  run: async (_agent, ctx) => {
    const [does, detail = ""] = ctx.messageText.split(" ");
    const before = ++runsHere;
    await ctx.emit({ type: "began", data: { does, threadId } });
    if (does === "wait") while (!existsSync(detail)) await delay(20);
    if (does === "print") {
      console.log(`printed by ${detail}`);
      await delay(20);
      console.error(`complained by ${detail}`);
    }
    if (does === "env") {
      process.env.TEST_SHARED = `changed by ${detail}`;
      process.env.STATION_SIGNAL_RUN_ID = "mine";
      process.env.TEST_SHARED_NEW = "new";
      const seen = [process.env.TEST_SHARED, process.env.STATION_SIGNAL_RUN_ID, "TEST_SHARED_NEW" in process.env];
      delete process.env.TEST_SHARED_NEW;
      return { seen, left: "TEST_SHARED_NEW" in process.env };
    }
    if (does === "throw-later") {
      setTimeout(() => { throw new Error("nobody catches this"); }, 10);
      await delay(60_000);
    }
    if (does === "break-shared") {
      failing = `shared ${detail}`;
      await delay(200);
    }
    if (does === "leave") setTimeout(() => { throw new Error(`left by ${detail}`); }, 50);
    if (does === "exit") process.exit(3);
    if (does === "exit-by-name") exit(4);
    if (does === "kill") process.kill(process.pid, "SIGKILL");
    if (does === "crash-oddly") {
      setTimeout(() => { throw Object.create(null); }, 10);
      await delay(60_000, undefined, { signal: ctx.signal });
    }
    if (does === "crash-in-microtask") {
      queueMicrotask(() => { throw new Error("crashed in a microtask"); });
      await delay(60_000, undefined, { signal: ctx.signal });
    }
    if (does === "crash") {
      if (detail === "watched") process.on("uncaughtException", () => process.exit(1));
      // Nobody awaits it.
      void delay(10).then(() => { throw new Error(`crashed ${detail}`); });
      await delay(60_000, undefined, { signal: ctx.signal });
    }
    if (does === "ignore-stop") await delay(60_000);
    if (does === "spin") for (;;);
    return { pid: process.pid, threadId, before, runId: process.env.STATION_SIGNAL_RUN_ID, listed: Object.keys(process.env).includes("STATION_SIGNAL_RUN_ID"), cwd: process.cwd() };
  },
});
