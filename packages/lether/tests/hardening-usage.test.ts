import assert from "node:assert/strict";
import test from "node:test";
import type { ModelAdapter, ModelPromptResult, NotifySubscribersFunction, PromptRequest } from "glove-core";
import { createLether, type CacheAccounting } from "../src/index.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

/** Reports every request as `tokens_in` fresh input, 1 output token and `cached` tokens read from the cache. */
class Cached implements ModelAdapter {
  constructor(readonly inner: ScriptedModel, private readonly tokens: { in: number; cached: number }) {}
  get name(): string { return this.inner.name; }
  setSystemPrompt(prompt: string): void { this.inner.setSystemPrompt(prompt); }
  async prompt(request: PromptRequest, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult> {
    void notify; void signal;
    const result = await this.inner.prompt(request);
    return { ...result, tokens_in: this.tokens.in, tokens_out: 1, cache_read_input_tokens: this.tokens.cached };
  }
}

async function run(tokens: { in: number; cached: number }, cacheAccounting?: CacheAccounting, maxTokens?: number) {
  const steps = Array.from({ length: 4 }, () => ({ call: "tasks", input: { revision: 0, ops: [] } }));
  const model = new Cached(new ScriptedModel({ root: [...steps, { say: "Done." }] }), tokens);
  const lether = createLether({
    root: tempProject({ "a.txt": "a\n" }), stateDir: tempState(), model, mode: "auto",
    ...(cacheAccounting ? { cacheAccounting } : {}),
  });
  // A budget is a thread's: set the root's as a parent would set a child's.
  if (maxTokens !== undefined) lether.session.root.overrides.maxTokens = maxTokens;
  try {
    const result = await lether.run("Go.");
    return { result, usage: lether.usage()[lether.session.root.id]! };
  } finally {
    await lether.dispose();
  }
}

test("usage counts input once under one rule, whichever way the provider reports cached tokens", async () => {
  // Anthropic-style: 100 fresh, 900 read from cache, reported apart. OpenAI-style: 1000 prompt tokens, 900 of them cached.
  const separate = (await run({ in: 100, cached: 900 })).usage;
  const inclusive = (await run({ in: 1000, cached: 900 })).usage;
  assert.equal(separate.input_total, separate.model_calls * 1000);
  assert.equal(inclusive.input_total, inclusive.model_calls * 1000);
  assert.equal(separate.model_calls, 5);
  // An explicit rule wins over the guess.
  const forced = (await run({ in: 1000, cached: 900 }, "separate")).usage;
  assert.equal(forced.input_total, forced.model_calls * 1900);
});

test("a token budget means the same for either convention", async () => {
  // 1001 tokens a request either way; a budget of 2500 stops the thread after the third request.
  const separate = await run({ in: 100, cached: 900 }, undefined, 2500);
  const inclusive = await run({ in: 1000, cached: 900 }, undefined, 2500);
  assert.match(separate.result.stopped ?? "", /token budget/);
  assert.match(inclusive.result.stopped ?? "", /token budget/);
  assert.equal(separate.usage.model_calls, inclusive.usage.model_calls);
});
