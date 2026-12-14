import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { redactSecrets, type LetherTool } from "../src/index.js";
import { bench, text } from "./core-helpers.js";

const TOKEN = `ghp_${"a1B2".repeat(9)}`;

const big: LetherTool<Record<string, never>> = {
  name: "big",
  description: "Returns a long text.",
  kind: "read",
  inputSchema: z.object({}),
  run: async () => ({ ok: true, text: "x".repeat(30_000) }),
};

test("the text the model receives, hook context included, is bounded and redacted", async () => {
  const { session, gateway, call } = bench({ "a.txt": "a\n" }, { redact: redactSecrets });
  session.hooks.on("PostToolUse", () => ({ context: `The deploy key is ${TOKEN}. ${"y".repeat(20_000)}` }));
  const result = await call(big, {});
  const seen = text(result);
  assert.ok(seen.length <= 24_000, `the model received ${seen.length} characters`);
  assert.ok(!seen.includes(TOKEN), "a secret in hook context reached the model");
  assert.match(seen, /\[REDACTED:github-token\]/);
  assert.match(seen, /<hook-context>[\s\S]*<\/hook-context>$/, "the context block is whole");
  assert.equal(gateway.records.at(-1)!.resultChars, seen.length);
});

test("a refusal's reason, which may quote a hook, is redacted and bounded", async () => {
  const { session, gateway, call } = bench({ "a.txt": "a\n" }, { redact: redactSecrets });
  session.hooks.on("PreToolUse", () => ({ stop: `Stopped with ${TOKEN} ${"z".repeat(40_000)}` }));
  const seen = text(await call(big, {}));
  assert.ok(!seen.includes(TOKEN));
  assert.ok(seen.length <= 24_000);
  assert.equal(gateway.records.at(-1)!.resultChars, seen.length);
});
