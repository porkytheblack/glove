import assert from "node:assert/strict";
import test from "node:test";
import { codeExtension } from "../src/code/extension.js";
import { codeService, enclosingSymbol } from "../src/code/service.js";
import { codeTool, type CodeInput } from "../src/code/tool.js";
import { createLether } from "../src/lether.js";
import { Session } from "../src/session.js";
import { FakeSemantic, TS_WORKSPACE } from "./code-helpers.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

function setup(options: { semantic?: FakeSemantic; files?: Record<string, string>; deny?: string[] } = {}) {
  const session = new Session({ root: tempProject(options.files ?? TS_WORKSPACE), stateDir: tempState(), ...(options.deny ? { rules: { deny: options.deny } } : {}) });
  const service = codeService(session, { ...(options.semantic ? { semantic: options.semantic } : {}) });
  const tool = codeTool(session, session.root, service);
  return { session, service, run: (input: CodeInput) => tool.run(input), describe: (input: CodeInput) => tool.describe!(input) };
}

const SERVICE = "packages/api/src/refunds/service.ts";

test("outline, definition, references and hover from the structural index say they are name-based", async () => {
  const { service, run } = setup();
  try {
    const outline = await run({ op: "outline", path: SERVICE });
    assert.equal(outline.ok, true);
    assert.match(outline.text, /^packages\/api\/src\/refunds\/service\.ts: 17 lines, 4 symbols \(structural outline\)\nimports: @acme\/db, \.\.\/util\.js\n4-12  class RefundService  \(exported\)\n {2}5  constructor\(private readonly db: Database\)\n {2}8-11  create\(id: string, amount: number\): \{ id: string; amount: number \}\n14-16  function createRefund\(id: string, amount: number\)  \(exported\)$/);

    const definition = await run({ op: "definition", symbol: "createRefund" });
    assert.match(definition.text, /^Name-based \(structural index, no type information\): 1 definition named createRefund\./);
    assert.match(definition.text, /packages\/api\/src\/refunds\/service\.ts:14 function createRefund: function createRefund\(id: string, amount: number\)/);

    // A position instead of a name: the word under the cursor on routes.ts line 4.
    const atUse = await run({ op: "definition", path: "packages/api/src/routes.ts", line: 4, column: 12 });
    assert.match(atUse.text, /named createRefund/);

    const references = await run({ op: "references", symbol: "createRefund" });
    assert.match(references.text, /^Name-based \(structural index, no type information\): 5 mentions of createRefund in 2 files/);
    assert.match(references.text, /packages\/api\/src\/routes\.ts:8 in retry: const first = createRefund\(body\.id, body\.amount\);/);

    const hover = await run({ op: "hover", symbol: "RefundService.create" });
    assert.match(hover.text, /^Name-based \(the declaration as written; no type information\):\npackages\/api\/src\/refunds\/service\.ts:8 method RefundService\.create\n {2}create\(id: string, amount: number\): \{ id: string; amount: number \}\n {2}Refund part of a payment\./);

    const diagnostics = await run({ op: "diagnostics", paths: [SERVICE, "packages/api/src/util.ts"] });
    assert.match(diagnostics.text, /No language server covers these files, so only syntax was checked/);
    assert.match(diagnostics.text, /packages\/api\/src\/util\.ts: no syntax errors\./);

    const map = await run({ op: "map", path: "packages/api" });
    assert.match(map.text, /^<repo-map dir="packages\/api" files="5">/);

    assert.equal((await run({ op: "outline", path: "package.json" })).ok, false);
    assert.equal((await run({ op: "outline", path: "packages/nope.ts" })).ok, false);
    assert.match((await run({ op: "map", path: SERVICE })).text, /is a file\. Use op=outline/);
    assert.equal((await run({ op: "definition" })).ok, false);
  } finally {
    await service.dispose();
  }
});

test("a semantic provider answers for the files it supports, and the index covers the rest and its failures", async () => {
  const semantic = new FakeSemantic({
    supports: (path) => path.endsWith(".ts"),
    definition: [{ path: SERVICE, line: 14, column: 17 }],
    references: [{ path: "packages/api/src/routes.ts", line: 4, column: 10 }, { path: "packages/api/src/routes.ts", line: 9, column: 25, preview: "createRefund(…)" }, { path: "/etc/passwd", line: 1, column: 1 }],
    hover: "function createRefund(id: string, amount: number): { id: string; amount: number }",
    diagnostics: [{ path: "packages/api/src/routes.ts", line: 4, column: 10, severity: "error", message: "Expected 3 arguments, but got 2.", code: "TS2554", source: "ts" }],
  });
  const { service, run } = setup({ semantic });
  try {
    const definition = await run({ op: "definition", path: "packages/api/src/routes.ts", line: 4, symbol: "createRefund" });
    assert.equal(definition.text, "Definition (from the language server):\npackages/api/src/refunds/service.ts:14: export function createRefund(id: string, amount: number) {");
    assert.deepEqual(semantic.asked, ["definition packages/api/src/routes.ts:4:10"], "the column is found from the symbol on the line");

    const references = await run({ op: "references", path: "packages/api/src/routes.ts", line: 4, column: 10 });
    assert.match(references.text, /^2 references in 1 file \(from the language server\):\npackages\/api\/src\/routes\.ts:4 in handle: return createRefund\(body\.id, body\.amount\);\npackages\/api\/src\/routes\.ts:9 in retry: createRefund\(…\)$/);

    assert.match((await run({ op: "hover", path: "packages/api/src/routes.ts", line: 4, column: 10 })).text, /\(from the language server\):\nfunction createRefund/);

    const diagnostics = await run({ op: "diagnostics", paths: ["packages/api/src/routes.ts", "packages/api/src/legacy.js"] });
    assert.match(diagnostics.text, /1 diagnostic in packages\/api\/src\/routes\.ts \(from the language server\):\npackages\/api\/src\/routes\.ts:4:10 error TS2554: Expected 3 arguments, but got 2\./);
    assert.match(diagnostics.text, /only syntax was checked[^\n]*\npackages\/api\/src\/legacy\.js: no syntax errors\./, "an unsupported file falls back to the parser");

    // An unsupported file goes to the index without asking the provider.
    const before = semantic.asked.length;
    assert.match((await run({ op: "definition", path: "packages/api/src/legacy.js", line: 4, column: 3 })).text, /^Name-based/);
    assert.equal(semantic.asked.length, before);
  } finally {
    await service.dispose();
  }

  const broken = new FakeSemantic({ fail: true });
  const second = setup({ semantic: broken });
  try {
    const answer = await second.run({ op: "references", path: "packages/api/src/routes.ts", line: 4, column: 10 });
    assert.equal(answer.ok, true);
    assert.match(answer.text, /^The language server failed \(server crashed\); this answer is name-based\.\nName-based/);
  } finally {
    await second.service.dispose();
  }
});

test("paths are confined and permission rules hold on every path a result would show", async () => {
  const { service, run, describe } = setup({ deny: ["read(packages/db/**)"] });
  try {
    assert.deepEqual(describe({ op: "outline", path: ".env" }), { paths: [".env"], tool: "read" });
    assert.throws(() => describe({ op: "outline", path: "../../etc/passwd" }), /outside the project root/);
    assert.match((await run({ op: "outline", path: ".env" })).text, /^Not run: Denied by rule read\(\.env\)/);
    assert.match((await run({ op: "outline", path: "../x.ts" })).text, /outside the project root/);
    assert.match((await run({ op: "outline", path: "packages/db/src/database.ts" })).text, /^Not run: Denied by rule read\(packages\/db\/\*\*\)/);

    const references = await run({ op: "references", symbol: "Database" });
    assert.doesNotMatch(references.text, /packages\/db\//);
    assert.match(references.text, /hidden by permission rules/);
    const definition = await run({ op: "definition", symbol: "connect" });
    assert.match(definition.text, /No definition named connect[^\n]*\(1 hidden by permission rules\.\)/);
    const map = await run({ op: "map" });
    assert.doesNotMatch(map.text, /packages\/db\//);
  } finally {
    await service.dispose();
  }
});

test("enclosingSymbol labels a range for other tools", async () => {
  const { session, service } = setup();
  try {
    assert.equal(await enclosingSymbol(session, SERVICE, 9, 10), "RefundService.create");
    assert.equal(await enclosingSymbol(session, "packages/api/src/routes.ts", 8), "retry");
    assert.equal(await enclosingSymbol(session, "README.md", 1), undefined);
    assert.equal((await service.packageFor(SERVICE))?.checks.test, "pnpm --filter @acme/api test");
  } finally {
    await service.dispose();
  }
});

test("end to end: the card in the system prompt, the code tool behind the gateway, impact on an edit, and explorers get the tool", async () => {
  const semantic = new FakeSemantic({ supports: () => false });
  const model = new ScriptedModel({
    root: [
      { call: "code", input: { op: "map", budgetTokens: 600 } },
      { call: "code", input: { op: "outline", path: ".env" } },
      { call: "read", input: { path: SERVICE } },
      { call: "edit", input: { path: SERVICE, old: "export function createRefund(id: string, amount: number) {", new: "export function createRefund(id: string, amount: number, reason: string) {" } },
      { call: "edit", input: { path: SERVICE, old: "  /** Refund part of a payment. */", new: "  /** Refund part of a payment, once. */" } },
      { call: "agent", input: { runs: [{ agent: "explore", goal: "Where is validate defined?" }] } },
      { say: "Mapped, edited, explored." },
      // The gate sends the thread back: files changed and nothing was verified.
      { say: "Not verified." }, { say: "Not verified." }, { say: "Not verified." },
    ],
    th_2: [
      { call: "code", input: { op: "definition", symbol: "validate" } },
      { say: "validate is in packages/api/src/util.ts:1" },
    ],
  });
  const agent = createLether({ root: tempProject(TS_WORKSPACE), stateDir: tempState(), model, mode: "accept-edits", extensions: [codeExtension({ semantic })] });
  try {
    const result = await agent.run("Add a reason to refunds.");
    assert.equal(result.complete, false);
    const root = model.seenBy("root");
    assert.match(root[0]!.system, /<project-card source="manifests">\nproject {3}acme \(pnpm workspace, 2 packages\)/);
    assert.match(root[0]!.system, /The code tool answers structural questions/);
    assert.ok(root[0]!.tools.includes("code"));
    assert.match(root[1]!.lastResult, /<repo-map dir=\\"\.\\" files=\\"7\\">/);
    assert.match(root[2]!.lastResult, /Not run: Denied by rule read\(\.env\)/);
    assert.match(root[4]!.lastResult, /Edited packages\/api\/src\/refunds\/service\.ts at line 14/);
    assert.match(root[4]!.lastResult, /<hook-context>\\ncreateRefund changed: function createRefund\(id: string, amount: number\) → function createRefund\(id: string, amount: number, reason: string\)\. `createRefund` has 3 callers in 1 file \(name-based\): packages\/api\/src\/routes\.ts:4 in handle, packages\/api\/src\/routes\.ts:8 in retry, packages\/api\/src\/routes\.ts:9 in retry\./);
    assert.doesNotMatch(root[5]!.lastResult, /hook-context/, "a comment-only edit changes no signature");

    const explorer = model.seenBy("th_2");
    assert.ok(explorer[0]!.tools.includes("code"), "a read-only extension tool reaches the explorer");
    assert.match(explorer[0]!.system, /<project-card/);
    assert.match(explorer[1]!.lastResult, /packages\/api\/src\/util\.ts:1 function validate/);
    assert.ok(agent.calls().some((call) => call.tool === "code" && call.decision === "deny"));
  } finally {
    await agent.dispose();
  }
  assert.equal(semantic.disposed, true);
});
