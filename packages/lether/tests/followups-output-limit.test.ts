import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assemble, loadSettings } from "../src/index.js";
import { options, tempDir } from "./assemble-helpers.js";
import { ScriptedModel, tempProject } from "./helpers.js";

test("assemble passes outputLimit to the agent: a reply at the limit with no stop reason counts as cut off", async () => {
  const root = tempProject({ "a.txt": "x\n" });
  // The plain scripted model reports no stop reason and one output token a call.
  const model = new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
  const assembled = await assemble({ ...options(root, tempDir("lether-home-"), model), persist: false, semantic: false, outputLimit: 1 });
  try {
    const result = await assembled.lether.run("What is 1+2+3+4?");
    assert.equal(result.complete, false);
    assert.equal(result.cutOff, "1 output tokens, at the limit of 1");
  } finally {
    await assembled.dispose();
  }
});

test("without outputLimit, a one-token reply with no stop reason is not taken as cut off", async () => {
  const root = tempProject({ "a.txt": "x\n" });
  const model = new ScriptedModel({ root: [{ say: "The sum is 10." }] });
  const assembled = await assemble({ ...options(root, tempDir("lether-home-"), model), persist: false, semantic: false });
  try {
    const result = await assembled.lether.run("What is 1+2+3+4?");
    assert.equal(result.cutOff, undefined);
    assert.equal(result.text, "The sum is 10.");
  } finally {
    await assembled.dispose();
  }
});

test("settings: maxOutputTokens is read, the nearest level wins, and a bad value is an error", () => {
  const home = tempDir("lether-home-");
  const root = tempDir("project");
  mkdirSync(join(home, ".lether"), { recursive: true });
  writeFileSync(join(home, ".lether", "settings.json"), JSON.stringify({ maxOutputTokens: 8000 }));
  assert.equal(loadSettings({ root, home }).settings.maxOutputTokens, 8000);
  const flagged = loadSettings({ root, home, flags: { maxOutputTokens: 16000 } });
  assert.equal(flagged.settings.maxOutputTokens, 16000);
  assert.ok(flagged.origins.some((origin) => origin.key === "maxOutputTokens" && origin.level === "flags"));
  mkdirSync(join(root, ".lether"), { recursive: true });
  writeFileSync(join(root, ".lether", "settings.json"), JSON.stringify({ maxOutputTokens: "lots" }));
  const bad = loadSettings({ root, home });
  assert.equal(bad.settings.maxOutputTokens, 8000);
  assert.ok(bad.errors.some((error) => /maxOutputTokens must be a positive whole number/.test(error)), bad.errors.join("\n"));
});
