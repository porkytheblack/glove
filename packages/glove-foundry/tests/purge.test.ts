// What is left of a worker once it is purged: nothing that was its own, and
// everything that belongs to the person or to another agent.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FoundryRun } from "../src/runtime.js";
import { ask, DESIGN, hire } from "./shop.js";
import { asked, decide, keep, openVault, OWNER, request, withVault } from "./vault-shop.js";

const QUESTION = `
title: Which paint?
tabs:
  - {id: paint, label: Paint, buttons: [{id: white, label: White}]}
`;

test("purging a worker takes its terminals, its caches, its runs and what it may use along", { timeout: 90_000 }, (t) => withVault(t, async ({ start, site }) => {
  const runtime = await start();
  const access = runtime.vault(OWNER);
  await runtime.createAgent("manager", { id: "boss", workspaceId: "acme", context: { vault: true } });
  await hire(runtime, "ann", { context: { vault: true } });
  const item = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });

  const askBranch = async (message: string): Promise<FoundryRun> => {
    const run = await runtime.waitForRun((await runtime.messageSubagent("boss", "branch", message)).runId!, { timeoutMs: 30_000 });
    assert.equal(run?.status, "completed", run?.error);
    return run!;
  };
  const branch = (await askBranch("hello")).agentId!;
  /** Both of them have one of everything. */
  const fill = async (agent: string, does: (message: string) => Promise<unknown>): Promise<void> => {
    await does(`[[say <terminal>\n${QUESTION.trim()}\n</terminal>]]`);
    await runtime.caches.define(agent, DESIGN);
    await does(`[[glove_vault_save ${JSON.stringify({ kind: "secret", title: "Printer", origins: [site.origin] })}]]`);
    const using = does(request(site.origin, item));
    await decide(access, await asked(access), { allow: "always" });
    await using;
  };
  await fill("ann", (message) => ask(runtime, "ann", message));
  await fill(branch, askBranch);

  const has = async (agent: string) => [
    (await runtime.terminals.list({ agentId: agent })).length,
    (await runtime.caches.list(agent)).length,
    (await access.saves()).filter((save) => save.agent === agent).length,
    (await access.grants()).filter((grant) => grant.agent === agent).length,
    Math.min(1, (await runtime.listRuns()).filter((run) => run.agentId === agent).length),
  ];
  const { token } = (await runtime.terminals.list({ agentId: branch }))[0]!;
  await runtime.archiveSubagent("boss", "branch");
  assert.deepEqual([await has(branch), await has("ann")], [[1, 1, 1, 1, 1], [1, 1, 1, 1, 1]], "a worker that is put away may come back");
  await runtime.purgeSubagent("boss", "branch");
  assert.deepEqual([await has(branch), await has("ann")], [[0, 0, 0, 0, 0], [1, 1, 1, 1, 1]]);
  assert.equal(await runtime.terminals.find(token), undefined, "its links lead nowhere");
  assert.deepEqual((await access.items()).map(({ id }) => id), [item], "what the person saved is theirs");
}));
