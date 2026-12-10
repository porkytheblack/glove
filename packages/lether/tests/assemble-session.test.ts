import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assemble, type Assembled } from "../src/index.js";
import { options, sessionProject } from "./assemble-helpers.js";
import { ScriptedModel } from "./helpers.js";

const PROGRAM = [
  "const outline = code.outline(\"src/price.ts\");",
  "const hit = notes.lookup({ query: \"from-js\" });",
  "const callers = code.callers(\"sum\");",
  "return { outline, hit, callers: callers.sites.map((site) => site.path) };",
].join("\n");

test("a full session: skill, MCP, execute_js, edit with diagnostics, verify, then continued after reopening", async () => {
  const { root, home } = await sessionProject();
  const model = new ScriptedModel({
    root: [
      { call: "glove_read_skill", input: { name: "fixing" } },
      { call: "notes__lookup", input: { query: "sum" } },
      { call: "execute_js", input: { code: PROGRAM } },
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "read", input: { path: "src/price.ts" } },
      { call: "edit", input: { path: "src/price.ts", old: "return n * 2;", new: "return \"two\";" } },
      { call: "edit", input: { path: "src/price.ts", old: "return \"two\";", new: "return n * 2;" } },
      { call: "shell", input: { command: "printenv SUMS_ENV" } },
      { call: "verify", input: {} },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      { say: "Fixed sum in src/sum.js:2; the test passes." },
    ],
  });

  let first: Assembled | undefined = await assemble(options(root, home, model));
  let sessionId: string | undefined;
  try {
    assert.equal(first.trust.state, "trusted");
    sessionId = first.sessionId;
    assert.match(sessionId ?? "", /^s_/);
    assert.ok(first.problems.some((problem) => /models\.plan names mystery/.test(problem)), "an unknown model name is a problem, not a crash");

    const result = await first.lether.run("sum(2, 3) returns -1. Fix it.");
    assert.equal(result.complete, true, result.problems.join("\n"));
    assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), "export function sum(a, b) {\n  return a + b;\n}\n");
    assert.match(result.report, /Verified:\n- T1 Fix sum: test passed/);

    const seen = model.seenBy("root");
    const system = seen[0]!.system;
    assert.match(system, /AGENTS-RULE: keep replies short\./, "AGENTS.md reached the prompt");
    assert.match(system, /APPENDED-PROMPT-LINE/, "prompt.append reached the prompt");
    for (const tool of ["glove_read_skill", "notes__lookup", "plugin_kit_notes__lookup", "execute_js", "code"]) assert.ok(seen[0]!.tools.includes(tool), `${tool} is offered`);

    assert.match(seen[1]!.lastResult, /FIXING-BODY/, "the skill was read");
    assert.match(seen[2]!.lastResult, /found:sum/, "the MCP read tool answered");
    assert.match(seen[3]!.lastResult, /found:from-js/, "execute_js reached the MCP group");
    assert.match(seen[3]!.lastResult, /price/, "execute_js reached the code group");
    assert.match(seen[8]!.lastResult, /diagnostics for src\/price\.ts: 1 introduced/, "the edit result carries diagnostics");
    assert.match(seen[9]!.lastResult, /diagnostics for src\/price\.ts: 0 introduced, 1 resolved/);
    assert.match(seen[10]!.lastResult, /from-settings/, "settings env reached the shell");
    assert.match(seen[11]!.lastResult, /test: passed/);
  } finally {
    await first.dispose();
    first = undefined;
  }

  const next = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { say: "Still fixed." },
    ],
  });
  const second = await assemble(options(root, home, next, { session: "latest" }));
  try {
    assert.equal(second.sessionId, sessionId, "the same session was reopened");
    assert.equal(second.interrupted, undefined, "the first run ended cleanly");
    const result = await second.lether.run("Is it still fixed?");
    assert.equal(result.complete, true, result.problems.join("\n"));
    assert.equal(result.text, "Still fixed.");
    const transcript = next.seenBy("root")[0]!.transcript;
    assert.match(transcript, /found:sum/, "the earlier conversation was restored");
    assert.match(transcript, /T1 completed: Fix sum|T1 .*completed/, "the ledger was restored");
  } finally {
    await second.dispose();
  }
});
