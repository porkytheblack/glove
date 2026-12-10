import assert from "node:assert/strict";
import { symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { diagnosticKey } from "../src/code/semantic.js";
import { createTypeScriptProvider } from "../src/lsp/index.js";
import { tempProject } from "./helpers.js";

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "esnext", moduleResolution: "bundler", noEmit: true }, include: ["src"] });

test("a type error introduced on disk is seen, then seen fixed", async () => {
  const root = tempProject({ "tsconfig.json": TSCONFIG, "src/a.ts": "export const n: number = 1;\n" }, { git: false });
  const provider = createTypeScriptProvider({ root });
  try {
    assert.equal(provider.compiler.from, "lether", "a project without node_modules uses Lether's compiler");
    assert.deepEqual(await provider.diagnostics(["src/a.ts"]), []);
    writeFileSync(join(root, "src/a.ts"), "// a comment\nexport const n: number = \"one\";\n");
    const errors = await provider.diagnostics(["src/a.ts"]);
    assert.equal(errors.length, 1);
    assert.deepEqual({ ...errors[0], message: undefined }, { path: "src/a.ts", line: 2, column: 14, severity: "error", message: undefined, source: "ts", code: "TS2322" });
    assert.match(errors[0]!.message, /Type 'string' is not assignable to type 'number'/);
    assert.equal(diagnosticKey(errors[0]!), `src/a.ts|error|TS2322|${errors[0]!.message}`);
    writeFileSync(join(root, "src/a.ts"), "// a comment\nexport const n: number = 1;\n");
    assert.deepEqual(await provider.diagnostics(["src/a.ts"]), []);
    assert.deepEqual(await provider.diagnostics(["README.md", "src/missing.ts"]), [], "unsupported and missing files are left out");
  } finally {
    await provider.dispose();
  }
});

test("definition, references and hover across files", async () => {
  const root = tempProject({
    "tsconfig.json": TSCONFIG,
    "src/lib.ts": "/** Adds two numbers. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n",
    "src/main.ts": "import { add } from \"./lib\";\n\nexport const three = add(1, 2);\nexport const seven = add(3, 4);\n",
  }, { git: false });
  const provider = createTypeScriptProvider({ root });
  try {
    const definition = await provider.definition({ path: "src/main.ts", line: 3, column: 22 });
    assert.equal(definition.length, 1);
    assert.deepEqual(definition[0], { path: "src/lib.ts", line: 2, column: 17, endLine: 2, endColumn: 20, preview: "export function add(a: number, b: number): number {" });

    const references = await provider.references({ path: "src/lib.ts", line: 2, column: 18 });
    assert.deepEqual(references.map((entry) => `${entry.path}:${entry.line}:${entry.column}`).sort(), [
      "src/lib.ts:2:17", "src/main.ts:1:10", "src/main.ts:3:22", "src/main.ts:4:22",
    ]);

    const hover = await provider.hover({ path: "src/main.ts", line: 3, column: 23 });
    assert.match(hover ?? "", /add\(a: number, b: number\): number/);
    assert.match(hover ?? "", /Adds two numbers\./);
    await assert.rejects(provider.definition({ path: "src/main.ts", line: 99, column: 1 }), /has 5 lines; there is no line 99/);
  } finally {
    await provider.dispose();
  }
});

test("columns count characters, not UTF-16 units, on both sides", async () => {
  const root = tempProject({
    "tsconfig.json": TSCONFIG,
    "src/u.ts": "const s = \"😀é\"; const target = 1;\nexport const x: string = target;\n",
  }, { git: false });
  const provider = createTypeScriptProvider({ root });
  try {
    // `target` starts at character 23 of line 1: the emoji is one column, two UTF-16 units.
    const definition = await provider.definition({ path: "src/u.ts", line: 2, column: 27 });
    assert.equal(definition[0]!.column, 23);
    const errors = await provider.diagnostics(["src/u.ts"]);
    assert.equal(errors[0]!.line, 2);
    assert.equal(errors[0]!.column, 14);
    const hover = await provider.hover({ path: "src/u.ts", line: 1, column: 25 });
    assert.match(hover ?? "", /const target: 1/);
  } finally {
    await provider.dispose();
  }
});

test("tsconfig paths are honoured, and a file created later resolves an import that failed", async () => {
  const root = tempProject({
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, module: "esnext", moduleResolution: "bundler", baseUrl: ".", paths: { "@lib/*": ["lib/*"] } }, include: ["app", "lib"] }),
    "lib/money.ts": "export type Cents = number;\nexport const zero: Cents = 0;\n",
    "app/main.ts": "import { zero } from \"@lib/money\";\nimport { later } from \"./later\";\nexport const total: number = zero + later;\n",
  }, { git: false });
  const provider = createTypeScriptProvider({ root });
  try {
    const before = await provider.diagnostics(["app/main.ts"]);
    assert.deepEqual(before.map((entry) => entry.code), ["TS2307"], "only ./later is missing; @lib/money resolves through paths");
    const definition = await provider.definition({ path: "app/main.ts", line: 1, column: 10 });
    assert.equal(definition[0]!.path, "lib/money.ts");
    writeFileSync(join(root, "app/later.ts"), "export const later = 2;\n");
    assert.deepEqual(await provider.diagnostics(["app/main.ts"]), []);
  } finally {
    await provider.dispose();
  }
});

test("a file with no tsconfig gets an inferred project; nothing outside the root is read", async () => {
  const root = tempProject({ "a.js": "export const a = 1;\n", "b.ts": "import { a } from \"./a.js\";\nconst b: string = a;\n" }, { git: false });
  symlinkSync(tmpdir(), join(root, "out"));
  const provider = createTypeScriptProvider({ root });
  try {
    assert.deepEqual((await provider.diagnostics(["b.ts"])).map((entry) => entry.code), ["TS2322"]);
    assert.equal(provider.supports("../x.ts"), false);
    assert.equal(provider.supports("x.py"), false);
    await assert.rejects(provider.diagnostics(["../elsewhere.ts"]), /outside the project root/);
    await assert.rejects(provider.hover({ path: "out/x.ts", line: 1, column: 1 }), /leaves the project root through a link/);
  } finally {
    await provider.dispose();
  }
});

test("warm questions are fast: the second check of an edited file reuses the service", async (t) => {
  const files: Record<string, string> = { "tsconfig.json": TSCONFIG };
  for (let index = 0; index < 60; index++) {
    files[`src/m${index}.ts`] = `import { v${index === 0 ? 0 : index - 1} } from "./m${index === 0 ? 0 : index - 1}";\nexport const v${index}: number = ${index === 0 ? "1" : `v${index - 1} + 1`};\n`;
  }
  files["src/m0.ts"] = "export const v0: number = 1;\n";
  const root = tempProject(files, { git: false });
  const provider = createTypeScriptProvider({ root });
  try {
    let started = performance.now();
    await provider.diagnostics(["src/m59.ts"]);
    const cold = performance.now() - started;
    writeFileSync(join(root, "src/m59.ts"), "import { v58 } from \"./m58\";\nexport const v59: string = v58;\n");
    started = performance.now();
    const errors = await provider.diagnostics(["src/m59.ts"]);
    const warm = performance.now() - started;
    assert.equal(errors.length, 1);
    // Generous: the machine is shared. The point is that warm is not a cold start again.
    assert.ok(warm < Math.max(cold / 2, 250), `warm ${warm.toFixed(0)} ms vs cold ${cold.toFixed(0)} ms`);
    t.diagnostic(`cold ${cold.toFixed(0)} ms, warm ${warm.toFixed(0)} ms`);
  } finally {
    await provider.dispose();
  }
});
