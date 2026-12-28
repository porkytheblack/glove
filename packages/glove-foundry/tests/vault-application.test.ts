import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { markTool, MemoryVaultStore, vaultTool } from "glove-vault";
import { FileVaultStore } from "glove-vault/file";
import { z } from "zod";
import { defineApplication } from "../src/application.js";
import { defineAgent } from "../src/definition.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { FoundryRuntime } from "../src/runtime.js";
import { assertKnownVaultTools, isVaultWork, vaultToolBehind, type VaultWork } from "../src/vaults.js";

const directory = await mkdtemp(join(tmpdir(), "foundry-vaults-"));
after(() => rm(directory, { recursive: true, force: true }));

const handler = new URL("./fixtures/vault-tools/send-invoice.mjs", import.meta.url);
const accepts = { key: { kinds: ["secret" as const], destination: "tool" } };
const invoice = vaultTool({ name: "send_invoice", description: "Send an invoice", inputSchema: z.object({ key: z.string() }), accepts, handler });
const vault = { store: new FileVaultStore(join(directory, "vault")), executor: { folder: join(directory, "executor") } };
const run = async () => "ok";

describe("an application with a vault", () => {
  for (const [what, options, problem] of [
    ["no store", { vault: { executor: vault.executor } as never }, /where sealed secrets are kept: vault\.store/],
    ["a store in memory", { vault: { ...vault, store: new MemoryVaultStore() } }, /store that lasts, such as FileVaultStore/],
    ["no executor", { vault: { store: vault.store } as never }, /how the executor is started: vault\.executor/],
    ["no folder for the executor", { vault: { ...vault, executor: {} as never } }, /how the executor is started: vault\.executor/],
    ["an adapter without the event journal", {
      vault, data: Object.create(new FileFoundryDataAdapter({ file: join(directory, "data.json") }), { putEvent: { value: undefined } }) as FileFoundryDataAdapter,
    }, /can't tell an agent how a call with a secret ended: it has no putEvent\./],
  ] as const) {
    it(`says so when it has ${what}`, () => {
      assert.throws(() => defineApplication({ name: "shop", ...options }), problem);
    });
  }

  const runtime = (definition: Partial<Parameters<typeof defineAgent>[0]>, application = {}, more: Partial<Parameters<typeof defineAgent>[0]> = {}) => new FoundryRuntime({
    rootDir: directory,
    agents: [["shop", definition], ["bank", more]].map(([route, chosen]) => ({
      route: String(route), executionName: String(route), filePath: join(directory, `${String(route)}/agent.ts`), relativePath: `${String(route)}/agent.ts`,
      definition: defineAgent({ description: "Sells", run, ...chosen as object } as never) as never,
    })),
    application: defineApplication({ name: "shop", ...application }),
  });

  it("is what an agent that has one needs, and the runtime says so before it starts", () => {
    assert.throws(() => runtime({ vault: true }), /"shop" has a vault, and the application doesn't say where secrets are kept/);
    assert.throws(() => runtime({ vault: { http: false } }), /has a vault/);
    runtime({ vault: true }, { vault });
    // A resolver answers for each run, and `false` asks for nothing.
    runtime({ vault: () => true });
    runtime({ vault: false });
  });

  it("has every tool once, whoever lists it", () => {
    runtime({ vault: { tools: [invoice] } }, { vault: { ...vault, tools: [invoice] } }, { vault: { tools: [invoice] } });
    const other = markTool({ name: "send_invoice", server: "the billing service", accepts, handler });
    assert.throws(() => runtime({ vault: { tools: [invoice] } }, { vault }, { vault: { tools: [other] } }), /Two different vault tools are called "send_invoice"/);
  });

  it("says which tool the executor was not started with", () => {
    assertKnownVaultTools(defineApplication({ name: "shop", vault: { ...vault, tools: [invoice] } }), [invoice], "shop");
    assert.throws(() => assertKnownVaultTools(defineApplication({ name: "shop", vault }), [invoice], "shop"), /"shop" picked the vault tool "send_invoice" while it ran, and the executor doesn't have it/);
  });

  it("leaves nothing in a definition to be guessed", () => {
    assert.throws(() => defineAgent({ description: "Sells", run, vault: "yes" as never }), /vault must be true, vault options, or a resolver/);
    assert.throws(() => defineAgent({ description: "Sells", run, vault: { tools: [{ name: "send_invoice" }] as never } }), /vault\.tools must be a list of tools from vaultTool and markTool/);
    assert.throws(() => defineAgent({ description: "Sells", run, vault: { waitMs: -1 } }), /vault\.waitMs must be a non-negative number/);
  });
});

describe("what a run asks the runtime for", () => {
  const call: VaultWork = { operation: "call", waitMs: 5, call: { tool: "glove_http_request", args: {}, marks: {}, ownerStarted: true, uid: "c1" } };

  it("is taken as a whole or not at all", () => {
    for (const work of [{ operation: "list" }, { operation: "save", save: { kind: "secret", title: "x" } }, call, { operation: "outcome", uid: "c1" }]) assert.equal(isVaultWork(work), true);
    for (const work of [undefined, null, "list", {}, { operation: "answer" }, { operation: "save" }, { operation: "save", save: null }, { ...call, waitMs: "5" }, { operation: "call", waitMs: 5, call: {} }, { operation: "outcome" }]) {
      assert.equal(isVaultWork(work), false, JSON.stringify(work));
    }
  });

  it("is refused by the tool it would take", () => {
    assert.equal(vaultToolBehind(call), "glove_http_request");
    assert.equal(vaultToolBehind({ ...call, call: { ...call.call, tool: "glove_vault_sign" } }), "glove_vault_sign");
    assert.equal(vaultToolBehind({ operation: "save", save: { kind: "secret", title: "x" } }), "glove_vault_save");
    assert.equal(vaultToolBehind({ ...call, call: { ...call.call, tool: "send_invoice" } }), undefined, "the application's own tools are the definition's to leave out");
    assert.equal(vaultToolBehind({ operation: "list" }), undefined);
  });
});
