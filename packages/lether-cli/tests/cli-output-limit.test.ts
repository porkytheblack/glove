import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { resolveLeadModel, type HeadlessResult } from "../src/index.js";
import { ScriptedModel, plainProject, run, tempHome } from "./cli-helpers.js";

/** Every reply is one output token with no stop reason, so a limit of 1 marks each as cut off. */
function cutModel(): ScriptedModel {
  return new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
}

const SUM = ["-p", "What is 1+2+3+4?", "--no-semantic", "--no-watch", "--no-persist"];

test("--max-output-tokens: a cut-off turn is named on stderr in one line and carried in json", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run([...SUM, "--max-output-tokens", "1", "--output-format", "json"], { cwd, home, model: cutModel() });
  assert.equal(out.code, 1, out.stderr);
  const result = JSON.parse(out.stdout.trim()) as HeadlessResult;
  assert.equal(result.complete, false);
  assert.equal(result.cutOff, "1 output tokens, at the limit of 1");
  const lines = out.stderr.split("\n").filter((line) => /cut off at its output limit/.test(line));
  assert.equal(lines.length, 1, out.stderr);
  assert.match(lines[0]!, /^lether: the model's reply was cut off at its output limit \(1 output tokens, at the limit of 1\), so the turn ended unfinished\. The limit is 1 output tokens; raise it with --max-output-tokens\.$/);
});

test("maxOutputTokens in the user's settings works as the flag does; without either nothing is cut off", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const plainRun = await run([...SUM, "--quiet"], { cwd, home, model: new ScriptedModel({ root: [{ say: "10" }] }) });
  assert.equal(plainRun.code, 0, plainRun.stderr);
  assert.doesNotMatch(plainRun.stderr, /cut off/);
  mkdirSync(join(home, ".lether"), { recursive: true });
  writeFileSync(join(home, ".lether", "settings.json"), JSON.stringify({ maxOutputTokens: 1 }));
  const out = await run([...SUM, "--quiet"], { cwd, home, model: cutModel() });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /lether: the model's reply was cut off at its output limit/);
});

test("--max-output-tokens is checked before anything runs", async () => {
  const cwd = plainProject();
  const home = tempHome();
  for (const bad of ["0", "ten", "1000001"]) {
    const out = await run([...SUM, "--max-output-tokens", bad], { cwd, home, model: cutModel() });
    assert.equal(out.code, 2, `${bad}: ${out.stderr}`);
    assert.match(out.stderr, /--max-output-tokens .*: give a whole number from 1 to 1000000\./);
  }
  const acp = await run(["acp", "--max-output-tokens", "0"], { cwd, home, model: cutModel() });
  assert.equal(acp.code, 2, acp.stderr);
  assert.match(acp.stderr, /--max-output-tokens 0: give a whole number/);
});

test("an adapter the CLI builds gets the cap as its maxTokens, and the setup carries it as the output limit", () => {
  const env = { OPENROUTER_API_KEY: "test-key-not-real" };
  const capped = resolveLeadModel({ provider: "openrouter", model: "vendor/some-model", env, maxTokens: 12345 });
  assert.ok(capped.ok);
  assert.equal(capped.setup.outputLimit, 12345);
  assert.equal((capped.setup.model as unknown as { maxTokens: number }).maxTokens, 12345);
  const plain = resolveLeadModel({ provider: "openrouter", model: "vendor/some-model", env });
  assert.ok(plain.ok);
  assert.equal(plain.setup.outputLimit, undefined);
  assert.notEqual((plain.setup.model as unknown as { maxTokens: number }).maxTokens, 12345, "the provider's own default");
});
