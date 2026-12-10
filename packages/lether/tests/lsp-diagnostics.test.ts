import assert from "node:assert/strict";
import test from "node:test";
import type { CodeDiagnostic, SemanticProvider } from "../src/code/semantic.js";
import { createLether } from "../src/index.js";
import { createSemanticProvider, describeChange, diagnosticsExtension } from "../src/lsp/index.js";
import { ScriptedModel, tempProject, tempState, type View } from "./helpers.js";
import { fakeServers } from "./lsp-helpers.js";

const PROJECT = {
  "package.json": JSON.stringify({ name: "typed", version: "1.0.0", type: "module" }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "esnext", moduleResolution: "bundler", noEmit: true }, include: ["src"] }),
  "src/price.ts": "export function price(cents: number): string {\n  return (cents / 100).toFixed(2);\n}\n",
  ".gitignore": "node_modules\n",
};

/** The context block the model saw last: what follows the newest `<location`. */
function lastContext(transcript: string): string {
  return transcript.slice(transcript.lastIndexOf("<location"));
}

test("end to end: an edit that breaks a type is told so, and the fix is told it resolved it", async () => {
  const root = tempProject(PROJECT);
  const provider = createSemanticProvider({ root, languageServers: false });
  const seen: Record<string, string> = {};
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/price.ts" } },
      { call: "edit", input: { path: "src/price.ts", old: "(cents / 100).toFixed(2)", new: "cents / 100" } },
      (view: View) => {
        seen.broken = view.lastResult;
        seen.brokenContext = lastContext(view.transcript);
        return { call: "edit", input: { path: "src/price.ts", old: "return cents / 100;", new: "return (cents / 100).toFixed(2);" } };
      },
      (view: View) => {
        seen.fixed = view.lastResult;
        seen.fixedContext = lastContext(view.transcript);
        return { say: "done" };
      },
    ],
  });
  const agent = createLether({ root, stateDir: tempState(), model, mode: "accept-edits", extensions: [diagnosticsExtension(provider)] });
  try {
    const result = await agent.run("Simplify price.");
    assert.equal(result.text, "done");
    assert.match(seen.broken!, /Edited src\/price\.ts at line 2/);
    assert.match(seen.broken!, /diagnostics for src\/price\.ts: 1 introduced, 0 resolved; 1 error in the file now/);
    assert.match(seen.broken!, /introduced: 2:3 error TS2322 Type 'number' is not assignable to type 'string'/);
    assert.match(seen.brokenContext!, /<diagnostics>\nErrors in files you are working on:\nsrc\/price\.ts:2:3 error TS2322/);
    assert.match(seen.fixed!, /diagnostics for src\/price\.ts: 0 introduced, 1 resolved\\nresolved: 2:3 error TS2322/);
    assert.doesNotMatch(seen.fixedContext!, /<diagnostics>/, "nothing is listed once the error is fixed");
  } finally {
    await agent.dispose();
  }
});

test("a slow provider never holds an edit past the budget", async () => {
  const root = tempProject(PROJECT);
  let calls = 0;
  const slow: SemanticProvider = {
    supports: (path) => path.endsWith(".ts"),
    definition: async () => [],
    references: async () => [],
    hover: async () => undefined,
    diagnostics: () => {
      calls++;
      return new Promise<CodeDiagnostic[]>((resolve) => setTimeout(() => resolve([]), 5000).unref());
    },
    dispose: async () => undefined,
  };
  let lastResult = "";
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/price.ts" } },
      { call: "edit", input: { path: "src/price.ts", old: "cents / 100", new: "cents / 100.0" } },
      (view: View) => { lastResult = view.lastResult; return { say: "done" }; },
    ],
  });
  const agent = createLether({ root, stateDir: tempState(), model, mode: "accept-edits", extensions: [diagnosticsExtension(slow, { budgetMs: 300, contextBudgetMs: 100 })] });
  try {
    const started = Date.now();
    await agent.run("Edit.");
    assert.match(lastResult, /diagnostics for src\/price\.ts still computing/);
    assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
    assert.ok(calls >= 2);
  } finally {
    await agent.dispose();
  }
});

test("diagnostics on edit through a language server, routed by the composed provider", async () => {
  const root = tempProject({ "notes.fk": "fine\n" });
  const provider = createSemanticProvider({ root, servers: fakeServers() });
  let lastResult = "";
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.fk" } },
      { call: "write", input: { path: "notes.fk", content: "ERROR(one) ERROR(two)\n" } },
      (view: View) => { lastResult = view.lastResult; return { say: "done" }; },
    ],
  });
  const agent = createLether({ root, stateDir: tempState(), model, mode: "accept-edits", extensions: [diagnosticsExtension(provider)] });
  try {
    await agent.run("Write.");
    assert.match(lastResult, /diagnostics for notes\.fk: 2 introduced, 0 resolved; 2 errors in the file now/);
    assert.match(lastResult, /introduced: 1:1 error E1 one/);
    assert.equal(provider.pool!.status()[0]!.state, "ready");
  } finally {
    await agent.dispose();
  }
  assert.equal(provider.pool!.status()[0]!.state, "stopped", "disposing the agent stops the server");
});

test("the composed provider routes by file and falls back to the compiler when a server becomes unavailable", async () => {
  const root = tempProject({ "a.fk": "ERROR(x)\n", "b.ts": "const crash: number = \"s\";\n", "c.py": "x = 1\n" }, { git: false });
  const servers = [{ ...fakeServers()[0]!, language: "typescript", extensions: [".fk", ".ts"] }];
  const provider = createSemanticProvider({ root, servers });
  try {
    assert.equal(provider.supports("c.py"), false);
    await assert.rejects(provider.hover({ path: "c.py", line: 1, column: 1 }), /No semantic support for c\.py/);
    assert.deepEqual((await provider.diagnostics(["a.fk", "b.ts", "c.py"])).map((entry) => `${entry.path} ${entry.source}`), ["a.fk fake"], "b.ts goes to the server too, which finds no marker in it");
    for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(provider.hover({ path: "b.ts", line: 1, column: 7 }), /exited/);
    assert.equal(provider.pool!.supports("b.ts"), false);
    assert.equal(provider.supports("b.ts"), true, "the in-process compiler takes over TypeScript");
    assert.deepEqual((await provider.diagnostics(["a.fk", "b.ts"])).map((entry) => `${entry.path} ${entry.code}`), ["b.ts TS2322"]);
  } finally {
    await provider.dispose();
  }
});

test("the change is described in a bounded way", () => {
  const at = (line: number, message: string, severity: CodeDiagnostic["severity"] = "error"): CodeDiagnostic => ({ path: "a.ts", line, column: 1, severity, message, code: "TS1" });
  const options = { maxLines: 3, severities: new Set(["error", "warning"]) };
  const before = { ok: true as const, value: [at(1, "old"), at(2, "same"), at(9, "hint", "info")] };
  const after = { ok: true as const, value: [at(5, "same"), ...Array.from({ length: 5 }, (_, index) => at(index + 1, `new ${index}\nsecond line`))] };
  const text = describeChange("a.ts", before, after, options)!;
  assert.equal(text, [
    "diagnostics for a.ts: 5 introduced, 1 resolved; 6 errors in the file now",
    "introduced: 1:1 error TS1 new 0",
    "introduced: 2:1 error TS1 new 1",
    "introduced: 3:1 error TS1 new 2",
    "… 3 more",
  ].join("\n"));
  assert.equal(describeChange("a.ts", before, { ok: true, value: before.value }, options), "diagnostics for a.ts: no change; 2 errors in the file");
  assert.equal(describeChange("a.ts", { ok: true, value: [] }, { ok: true, value: [] }, options), undefined);
  assert.equal(describeChange("a.ts", before, { ok: false, error: "server gone" }, options), "diagnostics for a.ts unavailable: server gone");
  assert.match(describeChange("a.ts", { ok: false, error: "timeout" }, after, options)!, /^diagnostics for a\.ts \(no baseline: timeout\): 6 errors now\nnow: /);
});
