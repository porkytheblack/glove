import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Effect } from "effect";
import { MemoryCacheStore } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";
import { storeContract } from "../../glove-terminals/tests/store-contract";
import { BUSES, stored } from "../../glove-terminals/tests/helpers";
import { defineApplication } from "../src/application.js";
import { composeAgent } from "../src/composition.js";
import { defineAgent } from "../src/definition.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { MemoryFoundryDataAdapter, type FoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";
import { terminalStoreOf } from "../src/terminals.js";

const directory = await mkdtemp(join(tmpdir(), "foundry-terminals-"));
after(() => rm(directory, { recursive: true, force: true }));
let files = 0;
const inFile = () => new FileFoundryDataAdapter({ file: join(directory, `data-${++files}.json`) });
const url = ({ token }: { token: string }) => `https://go.example.com/t/${token}`;

storeContract("MemoryFoundryDataAdapter", () => terminalStoreOf(new MemoryFoundryDataAdapter()));
storeContract("FileFoundryDataAdapter", () => terminalStoreOf(inFile()));

describe("terminals in a data adapter", () => {
  for (const make of [() => new MemoryFoundryDataAdapter(), inFile]) {
    const data = make();
    it(`go with a worker that is purged, and nobody else's do (${data.constructor.name})`, async () => {
      const store = terminalStoreOf(data);
      const worker = await Effect.runPromise(data.provisionAgent({
        id: "worker", definitionId: "parent/workers/child", provisioningKey: "key", workspaceId: "acme",
        durableSubagent: { parentAgentId: "parent", name: "child", status: "active" },
      }));
      const terminal = stored(BUSES, { agent: worker.id });
      await store.create(terminal);
      await store.create({ ...terminal, id: "trm_other", agent: "parent" });
      await Effect.runPromise(data.putAgent({ ...worker, durableSubagent: { ...worker.durableSubagent!, status: "archived" } }));
      await Effect.runPromise(data.purgeAgentData(worker.id));
      assert.deepEqual((await store.list()).map(({ id }) => id), ["trm_other"]);
      assert.equal(await store.get("trm_test"), null);
    });
  }

  it("are there for whoever opens the same file next", async () => {
    const file = join(directory, "again.json");
    await terminalStoreOf(new FileFoundryDataAdapter({ file })).create(stored(BUSES));
    assert.equal((await terminalStoreOf(new FileFoundryDataAdapter({ file })).get("trm_test"))!.document.title, "Which bus?");
  });
});

describe("an application with terminals and caches", () => {
  /** The adapter without some of its methods, as one somebody wrote before there were terminals. */
  const without = (...methods: Array<keyof FoundryDataAdapter>): FoundryDataAdapter =>
    Object.create(inFile(), Object.fromEntries(methods.map((method) => [method, { value: undefined }])));

  it("keeps them where every process finds them", () => {
    const application = defineApplication({ name: "shop", data: inFile(), terminals: { url }, caches: new FileCacheStore({ directory }) });
    assert.equal(application.terminals!.url(stored(BUSES)), "https://go.example.com/t/token");
  });

  for (const [what, options, problem] of [
    ["no data adapter", { terminals: { url } }, /data adapter that every process reads and writes/],
    ["data in memory", { terminals: { url }, data: new MemoryFoundryDataAdapter() }, /data adapter that every process reads and writes/],
    ["an adapter that can't keep them", { terminals: { url }, data: without("claimTerminal", "replaceTerminal") }, /can't keep terminals: it has no claimTerminal, replaceTerminal\./],
    ["an adapter without the event journal", { terminals: { url }, data: without("claimEvent") }, /can't tell an agent of an answer: it has no claimEvent\./],
    ["no address", { terminals: {} as never, data: inFile() }, /where their links lead: terminals\.url/],
    ["caches in memory", { caches: new MemoryCacheStore() }, /store that every process reads and writes, such as FileCacheStore/],
  ] as const) {
    it(`says so when it has ${what}`, () => {
      assert.throws(() => defineApplication({ name: "shop", ...options }), problem);
    });
  }

  const run = async () => "ok";
  const runtime = (definition: Partial<Parameters<typeof defineAgent>[0]>, application = {}) => new FoundryRuntime({
    rootDir: directory,
    agents: [{
      route: "shop", executionName: "shop", filePath: join(directory, "shop/agent.ts"), relativePath: "shop/agent.ts",
      definition: defineAgent({ description: "Sells", run, ...definition } as never) as never,
    }],
    application: defineApplication({ name: "shop", ...application }),
  });

  it("is what an agent that has them needs, and the runtime says so before it starts", () => {
    assert.throws(() => runtime({ terminals: true }), /"shop" has terminals, and the application doesn't say where their links lead/);
    assert.throws(() => runtime({ terminals: { templates: [] } }), /has terminals/);
    assert.throws(() => runtime({ caches: true }), /"shop" has caches, and the application doesn't say where they are kept/);
    runtime({ terminals: true, caches: true }, { data: inFile(), terminals: { url }, caches: new FileCacheStore({ directory }) });
    // A resolver answers for each run, and `false` asks for nothing.
    runtime({ terminals: () => true, caches: false });
  });

  it("leaves nothing in a definition to be guessed", () => {
    assert.throws(() => defineAgent({ description: "Sells", run, terminals: "yes" as never }), /terminals must be true, terminal options, or a resolver/);
    assert.throws(() => defineAgent({ description: "Sells", run, terminals: { templates: {} as never } }), /terminals\.templates must be a list/);
    assert.throws(() => defineAgent({ description: "Sells", run, terminals: { speaker: "Jo" as never } }), /terminals\.speaker must be a function/);
    assert.throws(() => defineAgent({ description: "Sells", run, terminals: { scope: "workspace" as never } }), /terminals\.scope must be "agent" or "conversation"/);
    assert.throws(() => defineAgent({ description: "Sells", run, caches: new MemoryCacheStore() as never }), /caches must be true or a resolver/);
    assert.equal(defineAgent({ description: "Sells", run, components: composeAgent(), terminals: true, caches: true }).terminals, true);
  });
});
