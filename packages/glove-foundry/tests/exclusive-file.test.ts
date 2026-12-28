import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach } from "node:test";
import { createFoundryApproval, listFoundryApprovals } from "../src/approval.js";
import {
  createFoundryCoreCommandRequest,
  settleFoundryCoreCommandRequest,
  waitForFoundryCoreCommandResult,
} from "../src/core-command-result.js";
import { createExclusiveFile } from "../src/exclusive-file.js";

const directories: string[] = [];
const directory = async () => {
  const made = await mkdtemp(join(tmpdir(), "foundry-exclusive-"));
  directories.push(made);
  return made;
};
afterEach(async () => { for (const made of directories.splice(0)) await rm(made, { recursive: true, force: true }); });

// Long enough that writing it takes several steps, with time to read in between.
const LONG = "x".repeat(3_000_000);

test("a file is created once, and nothing else is left beside it", async () => {
  const folder = await directory();
  const path = join(folder, "one.json");
  const made = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => createExclusiveFile(path, `${index}`)));
  assert.equal(made.filter((one) => one.status === "fulfilled").length, 1);
  for (const one of made) if (one.status === "rejected") assert.equal((one.reason as NodeJS.ErrnoException).code, "EEXIST");
  assert.deepEqual(await readdir(folder), ["one.json"]);
});

test("approvals can be listed while others are being asked for", async () => {
  const folder = await directory();
  const asked = Promise.all(Array.from({ length: 8 }, () => createFoundryApproval(folder, {
    runId: "run", definitionId: "agent", agentId: "a", conversationId: "c", workspaceId: "w", toolName: "send", toolInput: LONG,
  })));
  let done = false;
  void asked.then(() => { done = true; });
  while (!done) for (const approval of await listFoundryApprovals(folder)) assert.equal(approval.toolName, "send");
  assert.equal((await listFoundryApprovals(folder)).length, 8);
});

test("a run that waits for the controller reads a long answer whole", async () => {
  const folder = await directory();
  for (let round = 0; round < 6; round++) {
    const request = await createFoundryCoreCommandRequest(folder, { id: `command_${randomUUID()}`, runId: "run", type: "mesh" });
    const waiting = waitForFoundryCoreCommandResult(folder, request, new AbortController().signal, { cleanup: true });
    // Settled just when the run looks again.
    await new Promise((resolve) => setTimeout(resolve, 48 + round));
    await settleFoundryCoreCommandRequest(folder, request.id, { status: "success", output: LONG });
    assert.equal(await waiting, LONG);
  }
  assert.deepEqual(await readdir(folder), []);
});
