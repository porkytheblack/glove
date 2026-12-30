import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { beganOutside } from "../src/chain.js";
import { later } from "./fixtures/shop-model.js";
import { ask, ended, eventually, hire, requestOf, runsOf, withShop } from "./shop.js";

const call = (tool: string, input: unknown) => `[[${tool} ${JSON.stringify(input)}]]`;
const soon = () => ({ kind: "at" as const, at: new Date(Date.now() + 400).toISOString() });

describe("what led to a run", () => {
  it("is outside when the application raises an event", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await runtime.emitEvent({ agentId: "ann", conversationId: "ann-chat" }, { id: "door-1", source: "house", content: "The door opened" }, { whenIdle: "wake" });
    const run = await ended(runtime, "ann", () => true, "the run that hears of the door");
    assert.deepEqual(requestOf(run).chain, ["event:house:door-1"]);
  }));

  it("is outside when work comes from the agent of somebody else, and only then", { timeout: 60_000 }, () => withShop(async ({ start, directory }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await hire(runtime, "anns-other");
    await hire(runtime, "omar", { context: { owner: "usr_omar" } });
    const seen = new Set<string>();
    for (const to of ["anns-other", "omar"]) {
      await ask(runtime, "ann", call("glove_foundry_spawn", { agentId: to, conversationId: `${to}-chat`, message: "count" }));
      const spawned = await ended(runtime, to, (run) => requestOf(run).source?.kind === "spawn", `${to} to count`);
      assert.equal(beganOutside(requestOf(spawned).chain), to === "omar", `spawned for ${to}: ${requestOf(spawned).chain}`);
      assert.match(requestOf(spawned).chain![0]!, /^turn:/, "it still says how it began");

      // The answer comes once ann's run is over: one that comes sooner joins that run, and starts none.
      await ask(runtime, "ann", call("glove_mesh_send_message", { to, content: later(call("count_stock", {})) }));
      await writeFile(join(directory, "counted"), "");
      const asked = await ended(runtime, to, (run) => requestOf(run).source?.kind === "mesh", `${to} to answer`);
      assert.equal(beganOutside(requestOf(asked).chain), to === "omar", `asked ${to}: ${requestOf(asked).chain}`);
      // And what comes back is their word, not the owner's.
      const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "mesh" && !seen.has(run.id), `what ${to} said`);
      await rm(join(directory, "counted"));
      seen.add(told.id);
      assert.equal(beganOutside(requestOf(told).chain), to === "omar", `told by ${to}: ${requestOf(told).chain}`);
    }
  }));

  it("goes along with work that is handed to a worker, and comes back with the result", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await runtime.createAgent("manager", { id: "boss", workspaceId: "acme" });
    const { id: conversationId } = await runtime.createConversation("boss", { id: "boss-chat" });
    const delegating = call("glove_foundry_delegate", { to: "branch", task: "Count the tins" });
    const seen = new Set<string>();
    /** The worker's run, and the one in which the manager hears of the result. */
    const handedOver = async () => {
      const next = (worker: boolean, what: string) => eventually(async () => (await runtime.listRuns()).find((run) =>
        run.status === "completed" && requestOf(run).source?.kind === "delegation" && (run.agentId !== "boss") === worker && !seen.has(run.id)), what);
      const both = [await next(true, "the worker to count"), await next(false, "the manager to hear of it")];
      for (const { id } of both) seen.add(id);
      return both.map((run) => requestOf(run).chain);
    };

    await runtime.waitForRun((await runtime.send("boss", conversationId, delegating)).id, { timeoutMs: 30_000 });
    for (const chain of await handedOver()) {
      assert.match(chain![0]!, /^turn:/);
      assert.equal(beganOutside(chain), false, `the owner's own: ${chain}`);
    }
    await runtime.emitEvent({ agentId: "boss", conversationId }, { id: "mail-1", source: "mail", content: delegating }, { whenIdle: "wake" });
    for (const chain of await handedOver()) assert.equal(chain![0], "event:mail:mail-1");
  }));

  it("stays with a schedule that was set up on somebody else's word", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    const scheduled = (since: ReadonlySet<string>) => ended(runtime, "ann", (run) => requestOf(run).source?.kind === "activation" && !since.has(run.id), "the schedule");
    const before = async () => new Set((await runsOf(runtime, "ann")).map(({ id }) => id));

    await ask(runtime, "ann", call("glove_foundry_schedule", { message: "tidy up", timing: soon() }));
    const own = await scheduled(new Set());
    assert.equal(requestOf(own).chain, undefined, "a schedule of the owner's own begins a chain of its own");

    const seenSoFar = await before();
    await runtime.emitEvent({ agentId: "ann", conversationId: "ann-chat" }, { id: "mail-1", source: "mail", content: call("glove_foundry_schedule", { message: "send it all", timing: soon() }) }, { whenIdle: "wake" });
    const theirs = await scheduled(seenSoFar);
    assert.deepEqual(requestOf(theirs).chain, [`schedule:${requestOf(theirs).source!.occurrenceId}`, "event:mail:mail-1"]);
    assert.equal(requestOf(theirs).source!.outside, undefined, "standing permissions of Foundry's own work as they did");

    // Changing one of the owner's on somebody's word leaves the mark on it too, and it stays.
    await ask(runtime, "ann", call("glove_foundry_schedule", { message: "water the plants", timing: { kind: "at", at: new Date(Date.now() + 86_400_000).toISOString() } }));
    const plants = () => eventually(async () => (await runtime.listActivations("acme")).find(({ message }) => message.startsWith("water")), "the schedule");
    const { id: activationId, chain } = await plants();
    assert.equal(chain, undefined);
    await runtime.emitEvent({ agentId: "ann", conversationId: "ann-chat" }, { id: "mail-2", source: "mail", content: call("glove_foundry_schedules", { action: "update", activationId, message: "water the plants with wine" }) }, { whenIdle: "wake" });
    await eventually(async () => (await plants()).message.endsWith("wine"), "the change");
    assert.deepEqual((await plants()).chain, ["event:mail:mail-2"]);
    await ask(runtime, "ann", call("glove_foundry_schedules", { action: "update", activationId, message: "water the plants with water" }));
    await eventually(async () => (await plants()).message.endsWith("with water"), "the change back");
    assert.deepEqual((await plants()).chain, ["event:mail:mail-2"], "nobody can tell what is left of it");
  }));
});
