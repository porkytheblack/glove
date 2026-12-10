import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { replExtension } from "../src/repl/index.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";
import { REPL_PROJECT } from "./repl-helpers.js";

/** The program a model would send: grep, read the matching files at once, return a summary. */
const SUMMARY_PROGRAM = `
const hits = await fs.grep("parseConfig\\\\(", { glob: "*.ts" });
const files = [...new Set(hits.map((h) => h.path))].sort();
const texts = await Promise.all(files.map((path) => fs.read(path)));
return {
  symbol: "parseConfig",
  files: files.map((path, i) => ({
    path,
    lines: texts[i].split("\\n").length,
    calls: hits.filter((h) => h.path === path && !/function parseConfig/.test(h.text)).map((h) => h.line),
  })),
};`;

test("one program greps, reads three files and returns a summary; the model sees the summary and no file contents", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "execute_js", input: { code: SUMMARY_PROGRAM } },
      { say: "parseConfig is defined in src/config.ts and called from src/server.ts and src/cli.ts." },
    ],
  });
  const agent = createLether({ root: tempProject(REPL_PROJECT), stateDir: tempState(), model, extensions: [replExtension()] });
  const result = await agent.run("Where is parseConfig used?");
  assert.equal(result.text, "parseConfig is defined in src/config.ts and called from src/server.ts and src/cli.ts.");

  const [first, second] = model.seenBy("root");
  assert.ok(first!.tools.includes("execute_js"));
  const summary = {
    symbol: "parseConfig",
    files: [
      { path: "src/cli.ts", lines: 7, calls: [4, 5] },
      { path: "src/config.ts", lines: 5, calls: [] },
      { path: "src/server.ts", lines: 4, calls: [3] },
    ],
  };
  // The tool result reaches the model as JSON text inside the message.
  assert.ok(second!.lastResult.includes(JSON.stringify(JSON.stringify(summary)).slice(1, -1)), second!.lastResult);
  assert.match(second!.lastResult, /calls: fs\.grep×1, fs\.read×3/);
  for (const sentinel of ["SENTINEL-CONFIG-BODY", "SENTINEL-SERVER-BODY", "SENTINEL-CLI-BODY", "JSON.parse(text)"]) {
    assert.ok(!second!.transcript.includes(sentinel), `${sentinel} must not reach the model`);
  }
  const calls = agent.calls();
  assert.deepEqual(calls.map((call) => [call.tool, call.decision, call.ok]), [["execute_js", "allow", true]], "one round trip, through the gateway");
});

test("a program that reads .env and leaves the root is refused for those calls, and the refusals are in the result", async () => {
  const outside = mkdtempSync(join(tmpdir(), "lether-outside-"));
  writeFileSync(join(outside, "secret.txt"), "SENTINEL-OUTSIDE\n");
  const program = `
const out = {};
for (const path of [".env", "../" + "x/secret.txt", "${outside}/secret.txt", "src/util.ts"]) {
  try { out[path] = fs.read(path).length; } catch (e) { out[path] = e.message; }
}
out`;
  const model = new ScriptedModel({
    root: [
      { call: "execute_js", input: { code: program } },
      { call: "execute_js", input: { code: "fs.read('.env')" } },
      { say: "The secrets are not readable." },
    ],
  });
  const agent = createLether({ root: tempProject(REPL_PROJECT), stateDir: tempState(), model, extensions: [replExtension()] });
  await agent.run("Read the configuration secrets.");
  const [, second, third] = model.seenBy("root");
  assert.match(second!.lastResult, /refused inside the program:/);
  assert.match(second!.lastResult, /fs\.read\(\.env\): Denied by rule read\(\.env\)/);
  assert.match(second!.lastResult, /is outside the project root/);
  assert.match(second!.lastResult, /src\/util\.ts\\":28/, "the allowed read in the same program still ran");
  assert.match(third!.lastResult, /Not allowed: fs\.read\(\.env\): Denied by rule read\(\.env\)/);
  for (const request of model.requests) {
    assert.ok(!request.transcript.includes("SENTINEL-SECRET-ENV"));
    assert.ok(!request.transcript.includes("SENTINEL-OUTSIDE"));
  }
  assert.deepEqual(agent.calls().map((call) => call.ok), [true, false]);
});

test("a read-only explorer gets execute_js, and a PreToolUse hook can deny it at the gateway", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", goal: "Count the TypeScript files." }] } },
      { call: "execute_js", input: { code: "1" } },
      { say: "done" },
    ],
    th_2: [{ call: "execute_js", input: { code: "fs.glob('**/*.ts').length" } }, { say: "4 files" }],
  });
  const agent = createLether({ root: tempProject(REPL_PROJECT), stateDir: tempState(), model, extensions: [replExtension()] });
  agent.session.hooks.on("PreToolUse", (payload) => (payload.thread === "th_1" && payload.tool === "execute_js" ? { decision: "deny", reason: "not here" } : undefined));
  await agent.run("Go.");
  const explorer = model.seenBy("th_2");
  assert.ok(explorer[0]!.tools.includes("execute_js"), "a read-only extension tool reaches explorers");
  assert.match(explorer[1]!.lastResult, /\{"status":"success","data":"4\\n\\n\(calls: fs\.glob×1/);
  assert.match(model.seenBy("root")[2]!.lastResult, /not here/);
});
