import assert from "node:assert/strict";
import test from "node:test";
import type { ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { retrying, transientFailure } from "../src/index.js";
import { ofType, rig } from "./events-helpers.js";
import { ScriptedModel, type Step } from "./helpers.js";

/** What undici throws when a response stream is cut part way. */
const cutStream = (): Error => new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });

/** A scripted model whose calls fail, by call number from 1, before the script is consulted. */
class FlakyModel extends ScriptedModel {
  attempts = 0;
  constructor(scripts: Record<string, Step[]>, private readonly failures: ReadonlyMap<number, () => unknown>) {
    super(scripts, "flaky");
  }

  override async prompt(request: PromptRequest, notify?: NotifySubscribersFunction): Promise<ModelPromptResult> {
    const failure = this.failures.get(++this.attempts);
    if (failure) {
      // A stream that got part of the way before it broke.
      await notify?.("text_delta", { text: "Half an ans" });
      throw failure();
    }
    return super.prompt(request);
  }
}

test("transientFailure: transport failures and not-now statuses are, refusals and aborts are not", () => {
  assert.ok(transientFailure(cutStream()));
  assert.ok(transientFailure(new TypeError("fetch failed")));
  assert.equal(transientFailure(Object.assign(new Error("read"), { code: "ECONNRESET" })), "ECONNRESET");
  assert.equal(transientFailure(new Error("wrapped", { cause: new Error("again", { cause: Object.assign(new Error("x"), { code: "ETIMEDOUT" }) }) })), "ETIMEDOUT");
  assert.equal(transientFailure(Object.assign(new Error("Bad gateway"), { status: 502 })), "HTTP 502");
  assert.equal(transientFailure(Object.assign(new Error("Rate limited"), { status: 429 })), "HTTP 429");
  assert.equal(transientFailure(Object.assign(new Error("Provider returned error"), { code: 503 })), "HTTP 503");

  assert.equal(transientFailure(Object.assign(new Error("Context too long"), { status: 400 })), undefined);
  assert.equal(transientFailure(Object.assign(new Error("No key"), { status: 401 })), undefined);
  // The server's own answer settles it, whatever the words around it say.
  assert.equal(transientFailure(Object.assign(new Error("Connection error."), { status: 403 })), undefined);
  assert.equal(transientFailure(Object.assign(new Error("terminated"), { name: "AbortError" })), undefined);
  assert.equal(transientFailure(new Error("wrapped", { cause: Object.assign(new Error("aborted"), { name: "AbortError" }) })), undefined);
  assert.equal(transientFailure(new Error("No script for th_2.")), undefined);
  assert.equal(transientFailure("terminated"), undefined);
  assert.equal(transientFailure(undefined), undefined);
});

test("a model request whose stream broke is sent again, and the turn carries on where it was", async () => {
  const model = new FlakyModel(
    { root: [{ call: "read", input: { path: "src/sum.js" } }, { say: "Read it." }] },
    new Map([[2, cutStream]]),
  );
  const { agent, seen } = rig(model, { lether: { modelRetryWaitsMs: [5, 5] } });
  try {
    const result = await agent.run("Read src/sum.js.");
    assert.equal(result.text, "Read it.");
    assert.equal(model.attempts, 3);
    // The request that failed and the one that replaced it carried the same conversation.
    assert.equal(model.requests.length, 2);
    assert.match(model.seenBy("root")[1]!.lastResult, /sum/);
    const retries = ofType(seen, "notification").filter((event) => event.kind === "model-retry");
    assert.equal(retries.length, 1);
    assert.match(retries[0]!.text, /failed in transit \(.*\); sending it again, attempt 2/);
    assert.equal(retries[0]!.thread, "th_1");
    // One read ran, once.
    assert.equal(ofType(seen, "tool.finished").length, 1);
  } finally {
    await agent.dispose();
  }
});

test("a request that keeps failing in transit fails the turn after the waits are used up", async () => {
  const model = new FlakyModel({ root: [{ say: "never reached" }] }, new Map([[1, cutStream], [2, cutStream], [3, cutStream]]));
  const { agent, seen } = rig(model, { lether: { modelRetryWaitsMs: [5, 5] } });
  try {
    await assert.rejects(agent.run("Anything."), /terminated/);
    assert.equal(model.attempts, 3);
    assert.equal(ofType(seen, "notification").filter((event) => event.kind === "model-retry").length, 2);
  } finally {
    await agent.dispose();
  }
});

test("a request the model refused is not sent again, and neither is anything with retrying turned off", async () => {
  const refused = new FlakyModel({ root: [{ say: "never reached" }] }, new Map([[1, () => Object.assign(new Error("400 maximum context length exceeded"), { status: 400 })]]));
  const first = rig(refused, { lether: { modelRetryWaitsMs: [5, 5] } });
  try {
    await assert.rejects(first.agent.run("Anything."), /maximum context length/);
    assert.equal(refused.attempts, 1);
  } finally {
    await first.agent.dispose();
  }

  const off = new FlakyModel({ root: [{ say: "never reached" }] }, new Map([[1, cutStream]]));
  const second = rig(off, { lether: { modelRetryWaitsMs: [] } });
  try {
    await assert.rejects(second.agent.run("Anything."), /terminated/);
    assert.equal(off.attempts, 1);
  } finally {
    await second.agent.dispose();
  }
});

test("retrying: a later attempt gives a shared adapter this request's system prompt again", async () => {
  const sawSystem: string[] = [];
  let system = "";
  let calls = 0;
  const shared: ModelAdapter = {
    name: "shared",
    setSystemPrompt: (text) => { system = text; },
    prompt: async () => {
      sawSystem.push(system);
      if (++calls === 1) throw cutStream();
      return { messages: [{ sender: "agent", text: "ok" }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const wrapped = retrying(shared, {
    waitsMs: [1],
    // Another thread uses the same adapter while this request waits.
    onRetry: () => { shared.setSystemPrompt("You are thread th_2."); },
  });
  assert.equal(wrapped.name, "shared");
  wrapped.setSystemPrompt("You are the root.");
  const result = await wrapped.prompt({ messages: [] }, async () => undefined);
  assert.equal(result.messages[0]!.text, "ok");
  assert.deepEqual(sawSystem, ["You are the root.", "You are the root."]);
});

test("retrying: one wrapper used by two requests sends each again with its own system prompt", async () => {
  const sawSystem: string[] = [];
  let system = "";
  let calls = 0;
  const shared: ModelAdapter = {
    name: "shared",
    setSystemPrompt: (text) => { system = text; },
    prompt: async () => {
      sawSystem.push(system);
      if (++calls === 1) throw cutStream();
      return { messages: [{ sender: "agent", text: "ok" }], tokens_in: 1, tokens_out: 1 };
    },
  };
  let second: Promise<unknown> | undefined;
  const wrapped = retrying(shared, {
    waitsMs: [1],
    // A second request goes through the same wrapper while the first waits to be sent again.
    onRetry: () => {
      wrapped.setSystemPrompt("You are thread th_2.");
      second = wrapped.prompt({ messages: [] }, async () => undefined);
    },
  });
  wrapped.setSystemPrompt("You are the root.");
  await wrapped.prompt({ messages: [] }, async () => undefined);
  await second;
  assert.deepEqual(sawSystem, ["You are the root.", "You are thread th_2.", "You are the root."]);
});

test("retrying: an abort during the wait ends it with the failure, and no further attempt is made", async () => {
  let calls = 0;
  const adapter: ModelAdapter = {
    name: "down",
    setSystemPrompt: () => undefined,
    prompt: async () => { calls++; throw cutStream(); },
  };
  const controller = new AbortController();
  const wrapped = retrying(adapter, { waitsMs: [60_000, 60_000], onRetry: () => { setTimeout(() => controller.abort(), 10); } });
  const started = Date.now();
  await assert.rejects(wrapped.prompt({ messages: [] }, async () => undefined, controller.signal), /terminated/);
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 5000);

  // Already aborted when the request fails: no wait at all.
  const again = retrying(adapter, { waitsMs: [60_000] });
  await assert.rejects(again.prompt({ messages: [] }, async () => undefined, controller.signal), /terminated/);
  assert.equal(calls, 2);
});

test("retrying: a tool call announced by an attempt that failed is never passed on, and order is kept", async () => {
  let calls = 0;
  const adapter: ModelAdapter = {
    name: "blocks",
    setSystemPrompt: () => undefined,
    prompt: async (_request, notify) => {
      const attempt = ++calls;
      await notify("text_delta", { text: `text ${attempt}` });
      await notify("tool_use", { id: `call_${attempt}`, name: "read", input: {} });
      if (attempt === 1) throw cutStream();
      await notify("model_response_complete", { text: "", tool_calls: [{ id: "call_2", tool_name: "read", input_args: {} }], stop_reason: "tool_use", tokens_in: 1, tokens_out: 1 });
      return { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "call_2", tool_name: "read", input_args: {} }] }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const seen: string[] = [];
  const result = await retrying(adapter, { waitsMs: [1] }).prompt({ messages: [] }, async (name, data) => {
    seen.push(name === "tool_use" ? `tool_use ${(data as { id: string }).id}` : name === "text_delta" ? `text_delta ${(data as { text: string }).text}` : name);
  });
  assert.equal(result.messages[0]!.tool_calls?.[0]?.id, "call_2");
  assert.deepEqual(seen, ["text_delta text 1", "text_delta text 2", "tool_use call_2", "model_response_complete"]);
});
