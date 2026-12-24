import assert from "node:assert/strict";
import test from "node:test";
import type { StoreAdapter } from "glove-core";
import { ThreadStore, createLether } from "../src/index.js";
import { ContextMeter, LetherDatabase, LetherStore, promptTokens } from "../src/store/index.js";
import { BUGGY_PROJECT, tempProject, tempState } from "./helpers.js";
import { MeteredModel } from "./store-helpers.js";

/** A realistic loop: each request is the conversation so far, a little bigger every step. */
const growing = (step: number) => ({ tokens_in: 6_000 + step * 150, tokens_out: 120 });

async function fiftySteps(store: () => StoreAdapter, usage = growing) {
  const model = new MeteredModel(50, usage);
  let used: StoreAdapter | undefined;
  const agent = createLether({
    root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model,
    extensions: [{ name: "probe", store: () => (used = store()) }],
  });
  const result = await agent.run("Read src/sum.js fifty times.");
  return { model, result, store: used! };
}

test("store: fifty tool steps do not compact when the context stays small", async () => {
  for (const make of [() => new ThreadStore("t"), () => new LetherStore(new LetherDatabase(":memory:"), { session: "s", thread: "th_1" })]) {
    const { model, result, store } = await fiftySteps(make);
    assert.equal(result.text, "Read it.");
    assert.equal(model.step, 51);
    assert.equal(model.compactions, 0, `${store.constructor.name} compacted`);
    const spent = await store.getTokenConsumption!();
    // The old count (every request summed) passed the 100k limit long before the end.
    assert.ok(spent.tokens_in + spent.tokens_out > 400_000, String(spent.tokens_in));
    const pressure = await store.getTokenCount();
    assert.ok(pressure >= 6_000 + 50 * 150 + 120 && pressure < 20_000, `pressure ${pressure}`);
  }
});

test("store: the same fifty steps compact repeatedly when the count is cumulative usage", async () => {
  class Cumulative extends ThreadStore {
    override async getTokenCount() {
      const spent = await this.getTokenConsumption();
      return spent.tokens_in + spent.tokens_out;
    }
  }
  const { model } = await fiftySteps(() => new Cumulative("t"));
  assert.ok(model.compactions >= 3, `compacted ${model.compactions} times`);
});

test("store: a request near the limit compacts once, and spending survives the compaction", async () => {
  // Step 20 reports a 99k prompt: the next check is over the 100k limit.
  const usage = (step: number) => (step === 20 ? { tokens_in: 99_000, tokens_out: 1_500 } : growing(step));
  const { model, store } = await fiftySteps(() => new ThreadStore("t"), usage);
  assert.equal(model.compactions, 1);
  const messages = await store.getMessages();
  assert.equal(messages.filter((message) => message.is_compaction).length, 1);
  const spent = await store.getTokenConsumption!();
  assert.ok(spent.tokens_in > 400_000, "usage before the compaction is still counted");
  assert.ok(await store.getTokenCount() < 30_000);
});

test("store: cached prompt tokens are counted once, whichever way the provider reports them", () => {
  // Anthropic: input_tokens excludes the cache.
  assert.equal(promptTokens({ tokens_in: 40, tokens_out: 0, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 2_000 }), 82_040);
  // OpenAI-style: prompt_tokens includes cached_tokens.
  assert.equal(promptTokens({ tokens_in: 82_000, tokens_out: 0, cache_read_input_tokens: 80_000 }), 82_000);
  assert.equal(promptTokens({ tokens_in: 10_000, tokens_out: 0, cache_read_input_tokens: 5_000 }, "separate"), 15_000);

  const meter = new ContextMeter();
  meter.appended([{ sender: "user", text: "x" }], [4_000]);
  assert.equal(meter.value(), 1_000, "before any request, the estimate of the conversation");
  meter.report({ tokens_in: 30, tokens_out: 70, cache_read_input_tokens: 9_900 });
  assert.equal(meter.value(), 10_000);
  meter.appended([{ sender: "user", text: "tool results", tool_results: [] }], [8_000]);
  assert.equal(meter.value(), 12_000, "what was appended since the last request is added");
  meter.appended([{ sender: "user", text: "summary", is_compaction: true }], [400]);
  meter.reset();
  assert.equal(meter.value(), 100, "after a compaction only the summary on is visible");
});
