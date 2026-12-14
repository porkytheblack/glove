import assert from "node:assert/strict";
import test from "node:test";
import type { ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { ofType, rig, roundTrip } from "./events-helpers.js";
import { ScriptedModel, type Step } from "./helpers.js";

/**
 * A scripted model that reports a stop reason for each reply, the way real
 * adapters do in `model_response_complete`: `cut` marks the replies (by call
 * number, from 1) that ran into the output limit.
 */
class CutModel extends ScriptedModel {
  private call = 0;
  constructor(scripts: Record<string, Step[]>, private readonly cut: ReadonlySet<number>, private readonly reason = "max_tokens") {
    super(scripts, "cut");
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction): Promise<ModelPromptResult> {
    const result = await super.prompt(request);
    const message = result.messages[0]!;
    const cut = this.cut.has(++this.call);
    await notify?.("model_response_complete", {
      text: message.text ?? "", ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      stop_reason: cut ? this.reason : message.tool_calls?.length ? "tool_use" : "end_turn",
      tokens_in: result.tokens_in, tokens_out: result.tokens_out,
    });
    return result;
  }
}

/** Output tokens the events reported, which is what a surface would bill. */
function outputTokens(seen: ReturnType<typeof rig>["seen"]): number {
  return ofType(seen, "model.usage").reduce((sum, event) => sum + event.tokensOut, 0);
}

test("a reply cut off at the output limit is sent back, and the turn then completes", async () => {
  const model = new CutModel({ root: [{ say: "Let me work the sum out by hand: 1 + 2 + 3 + 4 +" }, { say: "The sum is 10." }] }, new Set([1]));
  const { agent, seen } = rig(model);
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(result.complete, true);
    assert.equal(result.text, "The sum is 10.");
    assert.equal(result.cutOff, undefined);
    const second = model.seenBy("root")[1]!;
    assert.match(second.transcript, /cut off at the model's output limit before any tool call or answer/);
    assert.match(second.transcript, /run them with a tool/);
    assert.equal(ofType(seen, "gate.round").length, 1);
    assert.equal(outputTokens(seen), model.requests.length);
  } finally {
    await agent.dispose();
  }
});

test("a reply cut off every time ends the turn incomplete, with the reason, after two retries", async () => {
  const model = new CutModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }, { say: "never asked for" }] }, new Set([1, 2, 3, 4]), "length");
  const { agent, seen } = rig(model);
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(model.requests.length, 3);
    assert.equal(result.complete, false);
    assert.equal(result.cutOff, "stop reason length");
    assert.ok(result.problems.some((problem) => /cut off at its output limit \(stop reason length\).*after 2 retries/.test(problem)), result.problems.join("\n"));
    const [finished] = ofType(roundTrip(seen), "turn.finished");
    assert.equal(finished!.complete, false);
    assert.equal(finished!.cutOff, "stop reason length");
    assert.equal(ofType(seen, "gate.round").length, 2);
    const notified = ofType(seen, "notification").find((event) => event.kind === "turn-finished");
    assert.match(notified!.text, /reply cut off at the output limit/);
    // Every model call is counted once, retries included.
    assert.equal(outputTokens(seen), 3);
  } finally {
    await agent.dispose();
  }
});

test("without a stop reason, a reply at the configured output limit counts as cut off", async () => {
  // The plain scripted model reports no stop reason and one output token a call.
  const model = new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
  const { agent } = rig(model, { lether: { outputLimit: 1 } });
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(result.complete, false);
    assert.equal(result.cutOff, "1 output tokens, at the limit of 1");
  } finally {
    await agent.dispose();
  }
});

test("a reply that ended normally is not cut off, whatever its length", async () => {
  const model = new CutModel({ root: [{ say: "The sum is 10." }] }, new Set());
  const { agent } = rig(model, { lether: { outputLimit: 1 } });
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(result.complete, true);
    assert.equal(model.requests.length, 1);
  } finally {
    await agent.dispose();
  }
});

test("an empty final reply is sent back once", async () => {
  const model = new CutModel({ root: [{ say: "" }, { say: "" }, { say: "never asked for" }] }, new Set());
  const { agent } = rig(model);
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(model.requests.length, 2);
    assert.match(model.seenBy("root")[1]!.transcript, /You ended the turn without an answer/);
    assert.equal(result.text, "");
  } finally {
    await agent.dispose();
  }
});

test("an empty reply after an answer is sent back, and the answer that follows is the result", async () => {
  const model = new CutModel({ root: [{ say: "" }, { say: "The sum is 10." }] }, new Set());
  const { agent } = rig(model);
  try {
    const result = await agent.run("What is 1+2+3+4?");
    assert.equal(result.text, "The sum is 10.");
    assert.equal(result.complete, true);
  } finally {
    await agent.dispose();
  }
});
