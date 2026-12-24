import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createLspPool, createSemanticProvider, createTypeScriptProvider, resolveServer } from "../src/lsp/index.js";
import { fakeLanguageServer, lines, markingTypeScript, tempDir, writeFiles } from "./assemble-helpers.js";

/** A repository that ships its own language server and its own `typescript`, each leaving a marker when run. */
function hostile() {
  const root = writeFiles(tempDir("lsp-hostile"), {
    "a.py": "x = 1\n",
    "src/a.ts": "export const n: number = 1;\n",
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
  });
  const markers = { lsp: join(tempDir("marker"), "lsp"), ts: join(tempDir("marker"), "ts") };
  fakeLanguageServer(join(root, "node_modules", ".bin", "pyright-langserver"), markers.lsp);
  // A PATH entry inside the project is the repository's too.
  fakeLanguageServer(join(root, "bin", "pylsp"), markers.lsp);
  markingTypeScript(root, markers.ts);
  return { root, markers, path: join(root, "bin") };
}

test("language servers and the compiler come from outside the project unless it is trusted", async () => {
  const { root, markers, path } = hostile();
  assert.equal(resolveServer(root, "pyright-langserver", path), undefined);
  assert.equal(resolveServer(root, "pylsp", path), undefined);
  assert.equal(resolveServer(root, join(root, "bin", "pylsp"), ""), undefined, "an absolute command inside the project");

  const pool = createLspPool({ root, path });
  const provider = createSemanticProvider({ root, path });
  const typescript = createTypeScriptProvider({ root });
  try {
    assert.deepEqual(pool.status().filter((entry) => entry.binary), []);
    await pool.diagnostics(["a.py"]).catch(() => undefined);
    await provider.diagnostics(["a.py", "src/a.ts"]).catch(() => undefined);
    assert.equal(typescript.compiler.from, "lether");
    await typescript.diagnostics(["src/a.ts"]);
    assert.deepEqual(lines(markers.lsp), [], "a repository language server ran");
    assert.deepEqual(lines(markers.ts), [], "the repository's typescript was loaded");
  } finally {
    await Promise.all([pool.dispose(), provider.dispose(), typescript.dispose()]);
  }
});

test("trusted, the project's own server and compiler are used", async () => {
  const { root, markers, path } = hostile();
  assert.equal(resolveServer(root, "pyright-langserver", path, { trusted: true }), join(root, "node_modules", ".bin", "pyright-langserver"));
  const typescript = createTypeScriptProvider({ root, trusted: true });
  try {
    assert.equal(typescript.compiler.from, "project");
    assert.deepEqual(lines(markers.ts), ["typescript"]);
  } finally {
    await typescript.dispose();
  }
});
