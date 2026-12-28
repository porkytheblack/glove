import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RunCauses, beganOutside, carrying, causeOfRequest, causeOfRun, chainLink, chainOfRun, chainOfSchedule, chainToKeep, chainWithPlaybook, joinCauses, joinChains, sameCause,
} from "../src/chain.js";
import { causeOfDelivery, type FoundryConversationDelivery } from "../src/delegation.js";
import type { FoundryRequest } from "../src/primitives.js";

const request = (more: Partial<FoundryRequest> = {}): FoundryRequest => ({ agentId: "ann", conversationId: "chat", workspaceId: "acme", message: "hello", ...more });

describe("what led to a piece of work", () => {
  it("begins with a turn or a schedule, and goes on with every run", () => {
    assert.deepEqual(chainOfRun(request(), "r1"), ["turn:r1"]);
    assert.deepEqual(chainOfRun(request({ source: { kind: "activation", id: "daily", occurrenceId: "daily@9" } }), "r1"), ["schedule:daily@9"]);
    assert.deepEqual(chainOfRun(request({ chain: ["turn:r1"] }), "r2"), ["turn:r1", "run:r2"]);
  });

  it("has a playbook once, however the chain comes back to it", () => {
    const paid = { id: "p1", playbookName: "paid" };
    const once = chainWithPlaybook(["event:bank:7"], "ann", paid);
    assert.deepEqual(once, ["event:bank:7", "playbook:ann:paid"]);
    assert.equal(chainWithPlaybook([...once!, "run:r1", "run:r2"], "ann", paid), undefined);
    assert.ok(chainWithPlaybook(once!, "omar", paid), "the same playbook of another agent is another one");
    assert.deepEqual(chainWithPlaybook([], "ann", { id: "p2" }), ["playbook:ann:p2"]);
  });

  it("stays short, and never forgets how it began or which playbooks ran", () => {
    const runs = Array.from({ length: 200 }, (_, index) => `run:${index}`);
    const chain = joinChains(["event:bank:7", "playbook:ann:paid"], runs, ["run:199", "playbook:omar:told"]);
    assert.deepEqual([chain[0], chain[1], chain.at(-1)], ["event:bank:7", "playbook:ann:paid", "playbook:omar:told"]);
    assert.equal(chain.length, 52);
    assert.equal(new Set(chain).size, chain.length);
  });

  it("never forgets that something came from outside, however long it gets", () => {
    const runs = Array.from({ length: 200 }, (_, index) => `run:${index}`);
    const chain = joinChains(["turn:r0", "run:a", chainLink.event("bank", "7"), chainLink.event("bank", "8")], runs);
    assert.deepEqual(chain.slice(0, 3), ["turn:r0", "event:bank:7", "run:150"]);
    assert.ok(beganOutside(joinChains(chain, runs.map((run) => `${run}b`))));
  });

  it("keeps ids from outside short, and still tells them apart", () => {
    const long = `${"a".repeat(500)}😀`;
    const [one, other] = [chainLink.event("mail", `${long}1`), chainLink.event("mail", `${long}2`)];
    assert.ok(one.length <= 211, String(one.length));
    assert.notEqual(one, other);
    assert.equal(one, chainLink.event("mail", `${long}1`));
    // A character of two halves is never cut in two.
    const split = chainLink.event("mail", "😀".repeat(300).slice(1));
    assert.equal(split, JSON.parse(JSON.stringify(split)));
    assert.doesNotMatch(split, /[\uD800-\uDBFF]~/);
  });

  it("is kept in part with what waits for somebody, and by schedules", () => {
    const chain = ["turn:r1", "run:r2", "event:bank:7", "playbook:ann:paid", "event:bank:8", "run:r3"];
    assert.deepEqual(chainToKeep(chain), ["turn:r1", "event:bank:7", "playbook:ann:paid"]);
    assert.deepEqual(chainToKeep(), []);
    // The runs of a schedule begin chains of their own, so that its playbooks may run every time.
    assert.deepEqual(chainOfSchedule(chain), ["event:bank:7"]);
    assert.deepEqual(chainOfSchedule(["turn:r1", "run:r2"]), []);
    const occurrence = request({ chain: [chainLink.schedule("daily@9"), "event:bank:7"], source: { kind: "activation", id: "daily", occurrenceId: "daily@9" } });
    assert.deepEqual(chainOfRun(occurrence, "r9"), ["schedule:daily@9", "event:bank:7", "run:r9"]);
  });

  it("is outside for what an application or a person passes on without a word about it", () => {
    const delivery = (value: object) => value as FoundryConversationDelivery;
    const door = { id: "door-1", source: "house", content: "The door opened" };
    assert.deepEqual(causeOfDelivery(delivery({ kind: "agent-message", pendingId: "r1", message: "The door opened", durable: { id: "r1", event: door, policy: {} } })), { chain: ["event:house:door-1"] });
    assert.deepEqual(causeOfDelivery(delivery({ kind: "agent-message", pendingId: "r1", message: "The door opened" })), { chain: ["event:message:r1"] });
    assert.deepEqual(causeOfDelivery(delivery({ kind: "mesh", side: "recipient", message: { id: "m2", kind: "message", from: { agentId: "usr_1", kind: "human" }, content: "Hi" } })), { chain: ["event:mesh:m2"] });
    assert.deepEqual(causeOfDelivery(delivery({ kind: "transmission", pendingId: "p1", routeId: "bank", eventId: "7", message: "" })), { chain: ["event:bank:7"] });
    assert.deepEqual(causeOfDelivery(delivery({ kind: "agent-message", pendingId: "m1", message: "Done", chain: ["turn:r1"], outside: true })), { chain: ["turn:r1"], outside: true });
    // Its own workers say what led to them; one that doesn't is from before chains were kept.
    assert.deepEqual(causeOfDelivery(delivery({ kind: "mesh", side: "starter", message: { id: "m3", kind: "ack", from: { agentId: "bob", name: "Bob" }, content: "" }, chain: ["event:agent:bob"], outside: true })), {}, "a read receipt has no words in it");
    assert.deepEqual(causeOfDelivery(delivery({ kind: "result", delegationId: "d1", agent: "coder", task: "Fix it", result: "Fixed" })), {});
  });

  it("is outside when anybody else had a part in one of its beginnings", () => {
    assert.equal(beganOutside(["turn:r1", "run:r2"]), false);
    assert.equal(beganOutside(["turn:r1", chainLink.event("bank", "7")]), true);
    assert.deepEqual(joinCauses([{ chain: ["tap:t1"] }, { chain: ["turn:r1", "tap:t1"], outside: true }]), { chain: ["tap:t1", "turn:r1"], outside: true });
    assert.deepEqual(joinCauses([]), {});
  });

  it("travels in a request without changing who sent it", () => {
    const cause = { chain: ["tap:t1"], outside: true } as const;
    const carried = carrying(request({ source: { kind: "mesh", id: "omar" } }), cause);
    assert.deepEqual(carried.source, { kind: "mesh", id: "omar", outside: true });
    assert.deepEqual(causeOfRequest(carried), cause);
    assert.deepEqual(causeOfRun(carried, "r1"), { chain: ["tap:t1", "run:r1"], outside: true });
    assert.deepEqual(carrying(request(), {}), request());
    assert.ok(sameCause(cause, { chain: ["tap:t1"], outside: true }));
    assert.ok(!sameCause(cause, { chain: ["tap:t1"] }));
  });

  it("is what a run says it is, once it has said so", async () => {
    const causes = new RunCauses(async (runId) => runId === "r1" ? request({ chain: ["tap:t1"] }) : undefined);
    assert.deepEqual(await causes.of("r1"), { chain: ["tap:t1", "run:r1"] });
    causes.hear("r1", { chain: ["tap:t1", "run:r1", "tap:t2"], outside: true });
    assert.deepEqual(await causes.of("r1"), { chain: ["tap:t1", "run:r1", "tap:t2"], outside: true });
    for (const nonsense of [undefined, null, "tap", { chain: "tap" }, { chain: [1] }]) causes.hear("r1", nonsense);
    assert.equal((await causes.of("r1")).chain?.length, 3, "what makes no sense changes nothing");
    assert.deepEqual(await causes.of("r2"), { chain: ["turn:r2"] });
  });
});
