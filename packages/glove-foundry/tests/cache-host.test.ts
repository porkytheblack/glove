import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Effect, Schema } from "effect";
import { MemoryCacheStore, type CacheChanged } from "glove-caches";
import { CacheHost, type CacheHostOptions } from "../src/cache-host.js";
import { cacheChangePredicate, cacheTransmission } from "../src/cache-transmission.js";
import { defineAgentApplication } from "../src/capabilities.js";
import { composeAgent } from "../src/composition.js";
import { defineConnection } from "../src/connection.js";
import { defineAgent } from "../src/definition.js";
import { defineTransmission, defineTransmissionEvent } from "../src/integration.js";
import { definePlaybookAction } from "../src/playbook.js";
import { MemoryFoundryDataAdapter, createAgentInstance } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";
import { DESIGN, playbook } from "./shop.js";

const invoice = (id: string) => ({ op: "insert", table: "invoices", row: { id, customer: "Ann", total: 40 } }) as const;

async function hosting(options: Partial<CacheHostOptions> = {}) {
  const store = new MemoryCacheStore();
  const data = new MemoryFoundryDataAdapter({ agents: [createAgentInstance("shopkeeper", { id: "ann" }), createAgentInstance("shopkeeper", { id: "omar" })] });
  const followed: CacheChanged[] = [];
  const failures: unknown[] = [];
  const host = new CacheHost({
    store, data, show: () => undefined, follow: async (_agentId, change) => { followed.push(change); }, failed: (_agentId, error) => { failures.push(error); }, ...options,
  });
  for (const agent of ["ann", "omar"]) assert.equal((await host.define(agent, DESIGN)).ok, true);
  return { host, store, followed, failures };
}

describe("caches in the runtime", () => {
  it("follow each change once, in the order they were made", async () => {
    const { host, store, followed } = await hosting();
    for (const id of ["1", "2", "3"]) await host.write("ann", { cache: "shop", write: [invoice(id)] });
    await host.changed("ann", "shop");
    assert.deepEqual(followed.map(({ changes }) => changes[0]?.id), ["1", "2", "3"]);
    assert.deepEqual(await store.events(), [], "nothing is left to follow");
  });

  it("keep a change until it has been followed", async () => {
    let broken = true;
    const seen: string[] = [];
    const { host, store, failures } = await hosting({ follow: async (_agentId, { id }) => {
      seen.push(id);
      if (broken) throw new Error("the playbooks can't be read");
    } });
    await host.write("ann", { cache: "shop", write: [invoice("1")] });
    assert.equal(failures.length, 1);
    assert.equal((await store.events()).length, 1, "it is still there for whoever comes next");
    broken = false;
    const deadline = Date.now() + 10_000;
    while ((await store.events()).length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(seen, [seen[0], seen[0]], "the same change came again");
    assert.deepEqual(await store.events(), []);
    host.stop();
  });

  it("go with an agent that is purged, and nobody else's do", async () => {
    const { host } = await hosting();
    await host.forget("ann");
    assert.deepEqual(await host.list("ann"), []);
    assert.equal((await host.list("omar")).length, 1);
  });
});

describe("the transmission that caches change by", () => {
  const changed = defineTransmissionEvent({ id: "changed", direction: "inbound" });
  const own = defineTransmission({
    id: "cache", name: "Cache", description: "A cache of the application's own", events: [changed],
    inbound: { config: Schema.Struct({}), event: Schema.Struct({ id: Schema.String }), classify: () => Effect.succeed(changed) },
  });
  const app = defineAgentApplication({
    id: "own", description: "Own", inbound: [own],
    connections: [defineConnection({ id: "own", description: "Own", transmissions: [own], connect: (context) => context.ready() })],
  });
  const agent = (more: Partial<Parameters<typeof defineAgent>[0]> = {}) => ({
    route: "plain", filePath: "/agents/plain/agent.ts", relativePath: "plain/agent.ts", executionName: "plain", definition: defineAgent({ id: "plain", description: "Has no caches", run: async () => "ok", ...more }),
  });

  it("is Foundry's own, so nothing else can pass for it", () => {
    assert.throws(() => new FoundryRuntime({ rootDir: process.cwd(), agents: [agent({ components: composeAgent(app) })] }), /Transmission "cache" is Foundry's own/);
  });

  it("reaches no agent that has no caches", async () => {
    const runtime = new FoundryRuntime({ rootDir: process.cwd(), agents: [agent()] });
    const look = definePlaybookAction({ id: "look", description: "Look" });
    const follow = playbook({ name: "follow", transmission: cacheTransmission, match: { predicate: { definition: cacheChangePredicate, parameters: { cache: "shop" } } }, directives: [{ action: look, instruction: "Look." }] });
    await assert.rejects(runtime.createAgent("plain", { id: "p", playbooks: [follow] }), /cache/);
  });
});
