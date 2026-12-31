import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FOUNDRY_CONFIG, unusedInConfig, type FoundryConfig } from "../src/config.js";

test("what a config says that nothing reads is told", () => {
  assert.deepEqual(unusedInConfig({}), []);
  assert.deepEqual(unusedInConfig(DEFAULT_FOUNDRY_CONFIG), []);
  assert.deepEqual(unusedInConfig({ execution: { mode: "single-process", threads: 2, ownProcess: ["coder"] } }), []);
  // A JavaScript config has nobody else to notice a slip.
  const told = unusedInConfig({ sever: {}, server: { onUncaughtErrors: "exit" }, execution: { threads: 2 } } as FoundryConfig);
  assert.equal(told.length, 3);
  assert.match(told[0]!, /^sever is no setting\. The settings there are .*\bserver\b/);
  assert.match(told[1]!, /^server\.onUncaughtErrors is no setting\. .*\bonUncaughtError\b/);
  assert.match(told[2]!, /^execution\.threads does nothing without execution\.mode: "single-process"/);
});
