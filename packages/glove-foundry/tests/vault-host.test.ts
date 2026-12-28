// The part of the runtime that keeps the vaults, with everything around it in
// the test's hands.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { MemoryVaultStore } from "glove-vault";
import type { FoundryVaultDelivery } from "../src/delegation.js";
import { createAgentInstance, MemoryFoundryDataAdapter } from "../src/primitives.js";
import { VaultHost, type VaultHostOptions } from "../src/vault-host.js";
import type { VaultApplication, VaultWork } from "../src/vaults.js";
import { eventually } from "./shop.js";
import { asked, decide, keep, openVault } from "./vault-shop.js";

const TOOL = "glove_http_request";
/** Nothing answers there, which is all these tests need. */
const ORIGIN = "https://supplier.invalid";
const agents = [createAgentInstance("shopkeeper", { id: "ann", name: "Ann's shop", workspaceId: "acme" }), createAgentInstance("shopkeeper", { id: "omar", workspaceId: "acme" })];
const [ann, omar] = agents;

async function hosting(t: Pick<TestContext, "after">, { application, ...options }: Omit<Partial<VaultHostOptions>, "application"> & { readonly application?: Partial<VaultApplication> } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "glove-foundry-vault-"));
  const deliveries: Array<{ readonly to: string } & FoundryVaultDelivery> = [];
  const reports: Array<{ readonly type: string; readonly data: Readonly<Record<string, unknown>> }> = [];
  const host = new VaultHost({
    application: { vault: { store: new MemoryVaultStore(), executor: { folder: join(folder, "executor"), keyService: true }, testing: true }, ...application },
    data: new MemoryFoundryDataAdapter({ agents }), tools: [],
    causeOf: async (runId) => ({ chain: [`turn:${runId}`] }),
    deliver: async (to, delivery) => { deliveries.push({ to, ...delivery }); return true; },
    goesOn: async () => false,
    report: (event) => { reports.push(event); },
    ...options,
  });
  t.after(async () => {
    host.stop();
    await host.idle();
    await host.close();
    await rm(folder, { recursive: true, force: true });
  });
  return { host, deliveries, reports };
}

const asker = (runId: string, agent = ann!) => ({ runId, agent, conversationId: `${agent.id}-chat` });
const calling = (uid: string, id: string): VaultWork => ({
  operation: "call", waitMs: 50,
  call: { tool: TOOL, args: { url: `${ORIGIN}/stock`, headers: { authorization: { $vault: id } } }, marks: { headers: { version: "0.1", kinds: ["secret"], destination: "url" } }, ownerStarted: true, uid },
});
const saving = (title: string): VaultWork => ({ operation: "save", save: { kind: "secret", title, origins: [ORIGIN] } });
const never = new AbortController().signal;

describe("vaults in the runtime", () => {
  it("belong to whoever the application says an agent works for, who reads the name it says", { timeout: 30_000 }, async (t) => {
    const { host } = await hosting(t, { application: { owner: ({ id }) => `usr_${id}`, shownAs: ({ id }) => ({ name: `Shop of ${id}` }) } });
    const vault = { vault: (owner: string) => host.of(owner) };
    const id = await keep(host.of("usr_ann"), await openVault(vault, "usr_ann"), "Supplier", { origins: [ORIGIN] });
    await openVault(vault, "usr_omar");
    assert.deepEqual(await host.answer({ operation: "list" }, asker("r1", omar), never), { ok: true, value: [] }, "no agent sees the vault of anybody else");
    const waiting = await host.answer(calling("c1", id), asker("r2"), never);
    assert.match(JSON.stringify(waiting), /release_pending/);
    const release = await asked(host.of("usr_ann"));
    assert.deepEqual([release.agent, release.agent_name, release.task, release.owner_started], ["ann", "Shop of ann", "turn:r2", true]);
    assert.match(JSON.stringify(await host.answer(calling("c2", id), asker("r3", omar), never)), /no_such_item/);
  });

  it("tell a conversation again until it has been told", { timeout: 30_000 }, async (t) => {
    let broken = true;
    const heard: string[] = [];
    const { host, reports } = await hosting(t, { deliver: async (_to, { deliveryId }) => {
      heard.push(deliveryId);
      if (broken) throw new Error("the data can't be written");
      return true;
    } });
    const vault = host.of("acme");
    await openVault({ vault: () => vault });
    await host.answer(saving("Supplier"), asker("r1"), never);
    const [wanted] = await vault.saves();
    await vault.declineSave(wanted!.id);
    await eventually(() => heard.length > 0, "the first try");
    assert.deepEqual(reports.map(({ type }) => type), ["vault.failed"]);
    broken = false;
    await eventually(() => heard.length > 1, "the second try");
    await host.idle();
    assert.deepEqual(heard, [`vault:${wanted!.id}`, `vault:${wanted!.id}`], "it goes by the same name, so it is one");
  });

  it("let go of what was asked in a conversation that is gone", { timeout: 30_000 }, async (t) => {
    const { host, reports } = await hosting(t, { deliver: async () => false });
    const vault = host.of("acme");
    const id = await keep(vault, await openVault({ vault: () => vault }), "Supplier", { origins: [ORIGIN] });
    await host.answer(calling("c1", id), asker("r1"), never);
    await decide(vault, await asked(vault), { allow: "task" });
    await eventually(() => reports.some(({ type }) => type === "vault.undeliverable"), "the report");
    assert.deepEqual(reports.find(({ type }) => type === "vault.undeliverable")?.data, { about: "call", id: "c1", agentId: "ann", conversationId: "ann-chat" });
    await eventually(async () => (await vault.grants()).length === 0, "what was allowed for the task to end");
  });

  it("keep what was allowed for a task while anything of it goes on", { timeout: 30_000 }, async (t) => {
    let busy = true;
    const { host, deliveries } = await hosting(t, { goesOn: async () => busy });
    const vault = host.of("acme");
    const id = await keep(vault, await openVault({ vault: () => vault }), "Supplier", { origins: [ORIGIN] });
    await host.answer(calling("c1", id), asker("r1"), never);
    await decide(vault, await asked(vault), { allow: "task" });
    await eventually(() => deliveries.length === 1, "the news");
    await host.settled("r1");
    assert.equal((await vault.grants()).length, 1);
    busy = false;
    await host.settled("r1");
    assert.equal((await vault.grants()).length, 0);
  });

  it("forget an agent that is purged, and nobody else", { timeout: 30_000 }, async (t) => {
    const { host } = await hosting(t);
    const vault = host.of("acme");
    const id = await keep(vault, await openVault({ vault: () => vault }), "Supplier", { origins: [ORIGIN] });
    for (const agent of agents) {
      await host.answer(saving(`For ${agent.id}`), asker(`save-${agent.id}`, agent), never);
      await host.answer(calling(`call-${agent.id}`, id), asker(`call-${agent.id}`, agent), never);
      await decide(vault, await asked(vault), { allow: "always" });
    }
    assert.deepEqual((await vault.grants()).map(({ agent }) => agent), ["ann", "omar"]);
    await host.forget(ann!);
    assert.deepEqual((await vault.grants()).map(({ agent }) => agent), ["omar"]);
    assert.deepEqual((await vault.saves()).map(({ labels }) => labels.title), ["For omar"]);
  });
});
