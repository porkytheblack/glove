/** Routes that were added while a runtime ran, and what names them, after the next start. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Layer } from "effect";
import { install } from "../src/capabilities.js";
import { discoverAgents } from "../src/discovery.js";
import { fileTopologyStore } from "../src/file-data.js";
import { definePlaybookAction } from "../src/playbook.js";
import { FoundryRuntime } from "../src/runtime.js";
import { memoryAccountDirectory, memoryEventStore } from "../src/services.js";
import { paymentReceived, payments, paymentsApp, paymentsRoute, shopApplication } from "./fixtures/shop.js";
import { playbook } from "./shop.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");

test("a playbook may name a route that was added while an earlier runtime ran", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-routes-"));
  process.env.FOUNDRY_TEST_SHOP_DIR = directory;
  const agents = await discoverAgents({ agentsDir: resolve(rootDir, "shop-agents") });
  const running: FoundryRuntime[] = [];
  t.after(async () => {
    for (const runtime of running) await runtime.stop().catch(() => undefined);
    delete process.env.FOUNDRY_TEST_SHOP_DIR;
    await rm(directory, { recursive: true, force: true });
  });
  const start = async () => {
    const runtime = new FoundryRuntime({
      rootDir, agents,
      application: shopApplication(directory, { services: Layer.mergeAll(memoryAccountDirectory([]), fileTopologyStore(join(directory, "topology.json")), memoryEventStore) }),
      applicationFilePath: resolve(rootDir, "shop.application.ts"),
      config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10 } },
    });
    running.push(runtime);
    await runtime.start();
    return runtime;
  };

  const first = await start();
  await first.putRoute(paymentsRoute);
  await first.createAgent("shopkeeper", {
    id: "ada", workspaceId: "acme", installations: [install(paymentsApp)],
    playbooks: [playbook({
      name: "record-payments", transmission: payments, match: { event: paymentReceived, routes: [paymentsRoute] }, applications: [paymentsApp],
      directives: [{ action: definePlaybookAction({ id: "record" }), instruction: "Write it down." }],
    })],
  });
  await first.stop();

  const second = await start();
  assert.deepEqual((await second.listRoutes()).map(({ id }) => id), [paymentsRoute.id]);
  assert.deepEqual((await second.listAgentInstances()).map(({ id, playbooks }) => [id, playbooks.length]), [["ada", 1]]);
});
