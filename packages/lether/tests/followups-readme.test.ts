import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

// The example in packages/lether/README.md, run as written with a scripted model in place of a real one.
test("the README's createLether example runs: the fix lands, the check passes, the gate is satisfied", async () => {
  const root = tempProject(BUGGY_PROJECT);
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "verify", input: { checks: ["test"] } },
      { say: "Fixed sum: it subtracted instead of adding." },
    ],
  });

  // --- README example, from here ---
  const lether = createLether({
    root,                                     // a git checkout
    model,                                    // any glove-core ModelAdapter
    mode: "accept-edits",                     // plan | default | accept-edits | auto
    rules: { allow: ["shell(node --test)"] }, // the project's test command may run
    checks: { test: "node --test" },          // optional: what "test" means here
    stateDir: tempState(),                    // optional: logs and the private git index
  });
  try {
    const result = await lether.run("sum(2, 3) returns -1. Fix it.");
    // --- to here ---
    assert.equal(result.text, "Fixed sum: it subtracted instead of adding.");
    assert.equal(result.complete, true, result.problems.join("\n"));
    assert.match(result.report, /Verified/);
    assert.match(result.report, /test/);
    assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), "export function sum(a, b) {\n  return a + b;\n}\n");
  } finally {
    await lether.dispose();
  }
});
