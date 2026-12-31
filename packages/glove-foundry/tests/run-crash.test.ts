/** How a run ends that crashes, or that ends its process, and what comes after it in its conversation. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { FoundryExecutionConfig } from "../src/config.js";
import { FoundryRuntime } from "../src/runtime.js";

const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));

const PLACES: ReadonlyArray<readonly [string, FoundryExecutionConfig, boolean]> = [
  ["in a process of its own", { mode: "process-per-run" }, true],
  ["in single-process mode, in a process of its own", { mode: "single-process", threads: 1, ownProcess: ["worker"] }, true],
  ["on a shared thread", { mode: "single-process", threads: 1 }, false],
  ["on the server's thread", { mode: "single-process", threads: 0 }, false],
];

for (const [where, execution, isAlone] of PLACES) test(`a run that crashes says why, and its conversation goes on at once (${where})`, async () => {
  const runtime = await FoundryRuntime.discover({
    rootDir: fixtures,
    agentsDir: resolve(fixtures, "shared-agents"),
    // None waits for a place, so that what the next run of a conversation waits for is the one before it.
    config: { execution: { pollIntervalMs: 20, maxConcurrent: 20, ...execution } },
  });
  const { write } = process.stderr;
  let said = "";
  // The test runner takes a promise that nobody awaits for the test's own.
  const listeners = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.stderr.write = ((text: string) => { said += text; return true; }) as typeof write;
  try {
    await runtime.start();
    await runtime.createAgent("worker", { id: "worker" });
    // What a run does, and how it ends.
    const ends: ReadonlyArray<readonly [string, RegExp]> = [
      ["crash loudly", /^Uncaught error: crashed loudly$/],
      ["crash-oddly", /^Uncaught error: An error that can't be printed$/],
      ["crash-in-microtask", /^Uncaught error: crashed in a microtask$/],
      ["exit", /^The run called process\.exit\(3\)\.$/],
      ["exit-by-name", /^The run called process\.exit\(4\)\.$/],
      ...(isAlone ? [["crash watched", /^Uncaught error: crashed watched$/], ["kill", /^Child process exited unexpectedly$/]] as const : []),
    ];
    await Promise.all(ends.map(async ([does, error]) => {
      const conversation = await runtime.createConversation("worker");
      const first = await runtime.send("worker", conversation.id, does);
      const over = await runtime.waitForRun(first.id, { timeoutMs: 30_000 });
      assert.equal(over?.status, "failed", does);
      assert.match(over!.error!, error);
      const next = await runtime.waitForRun((await runtime.send("worker", conversation.id, "hello")).id, { timeoutMs: 30_000 });
      assert.equal(next?.status, "completed");
      const waited = Date.parse(next!.startedAt!) - Date.parse(over!.completedAt!);
      assert.ok(waited < 5_000, `after "${does}" the next run waited ${waited} ms`);
      const crash = runtime.observability.list({ runId: first.id }).find(({ type }) => type === "agent.foundry.run.uncaught");
      assert.equal(crash?.agent, does.startsWith("crash") ? "worker" : undefined);
      if (does.startsWith("crash ")) assert.match(said, new RegExp(`Run ${first.id} of worker failed: nobody caught an error in it\\. Nothing else is affected\\.\\nError: ${does.replace("crash", "crashed")}\\n\\s+at `));
    }));
    assert.equal(runtime.observability.list().some(({ type }) => type === "run.steer.release-timeout"), false);
    const { ok, uncaughtErrors, runs } = await runtime.health();
    assert.deepEqual([ok, uncaughtErrors, (runs as { mode: string }).mode], [true, { count: 0 }, execution.mode], "a run's own error is not the server's");
  } finally {
    await runtime.stop();
    process.stderr.write = write;
    for (const listener of listeners) process.on("unhandledRejection", listener);
  }
});
