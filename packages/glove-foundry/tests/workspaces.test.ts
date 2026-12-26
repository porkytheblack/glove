import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ask, eventually, hire, logged, runsOf, withShop } from "./shop.js";

describe("an agent and the workspaces of others", () => {
  it("can't start work for an agent of another workspace, now or later", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await hire(runtime, "zoe", { workspaceId: "elsewhere" });
    await hire(runtime, "bob");

    await ask(runtime, "ann", `[[glove_foundry_spawn ${JSON.stringify({ agentId: "zoe", conversationId: "zoe-chat", message: "hello from ann" })}]]`);
    await ask(runtime, "ann", `[[glove_foundry_schedule ${JSON.stringify({ timing: { kind: "at", at: new Date(Date.now() + 86_400_000).toISOString() }, agentId: "zoe", conversationId: "zoe-chat", message: "later" })}]]`);
    // The one after them is allowed, so by its end the two before it were handled.
    await ask(runtime, "ann", `[[glove_foundry_spawn ${JSON.stringify({ agentId: "bob", conversationId: "bob-chat", message: "hello from ann" })}]]`);
    await eventually(async () => (await runsOf(runtime, "bob")).some((run) => run.status === "completed"), "bob's run");

    assert.deepEqual((await runsOf(runtime, "zoe")).length, 0, "nobody in another workspace is woken");
    assert.deepEqual((await runtime.listActivations("elsewhere")).length + (await runtime.listActivations("acme")).length, 0);
    const refused = logged(runtime, "core.command.failed").map(({ error }) => String(error));
    assert.equal(refused.length, 2);
    for (const error of refused) assert.match(error, /Agent "zoe" is in another workspace/);
  }));

  it("can't put work into a conversation of somebody else", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await hire(runtime, "bob");
    await ask(runtime, "ann", `[[glove_foundry_spawn ${JSON.stringify({ conversationId: "bob-chat", message: "hello" })}]]`);
    const [refused] = await eventually(() => { const all = logged(runtime, "core.command.failed"); return all.length > 0 && all; }, "the refusal");
    assert.match(String(refused!.error), /Conversation "bob-chat" does not belong to agent instance/);
    assert.equal((await runsOf(runtime, "bob")).length, 0);
  }));
});
