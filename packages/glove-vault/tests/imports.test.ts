// What the entry points bring along. `glove-vault` and `glove-vault/keyholder`
// have to load in a browser. The keyholder handles the keys on a person's own
// device and the executor's program handles the values, and neither may run
// anybody else's code.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

interface Loaded {
  /** Every file that is loaded, by its address, with the names it uses without declaring them as a property. */
  readonly files: ReadonlyMap<string, ReadonlySet<string>>;
  /** Everything it asks for that isn't a file next to it. */
  readonly packages: ReadonlySet<string>;
  /** The files that load something whose name is only known while they run. */
  readonly openEnded: ReadonlyArray<string>;
}

/** What a file imports once it is compiled, and every name it uses. */
function read(file: string, text: string): { imports: string[]; names: Set<string>; openEnded: boolean } {
  const imports: string[] = [];
  const names = new Set<string>();
  let openEnded = false;
  const allTypes = (list: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) => list.length > 0 && list.every((entry) => entry.isTypeOnly);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const erased = clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings) && allTypes(bindings.elements));
      if (!erased) imports.push((node.moduleSpecifier as ts.StringLiteral).text);
      return;
    }
    if (ts.isExportDeclaration(node)) {
      const erased = node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) && allTypes(node.exportClause.elements));
      if (node.moduleSpecifier && !erased) imports.push((node.moduleSpecifier as ts.StringLiteral).text);
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [name] = node.arguments;
      if (name && ts.isStringLiteralLike(name)) imports.push(name.text);
      else openEnded = true;
    }
    if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !ts.isPropertyAssignment(node.parent)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return { imports, names, openEnded };
}

async function load(entry: URL, inside: (name: string) => string | undefined = () => undefined): Promise<Loaded> {
  const files = new Map<string, ReadonlySet<string>>();
  const packages = new Set<string>();
  const open: string[] = [];
  const waiting = [entry.href];
  for (let href = waiting.pop(); href; href = waiting.pop()) {
    if (files.has(href)) continue;
    const { imports, names, openEnded } = read(href, await readFile(fileURLToPath(href), "utf8"));
    files.set(href, names);
    if (openEnded) open.push(href.slice(href.indexOf("/src/") + 5));
    for (const name of imports) {
      if (name.startsWith(".")) {
        const next = new URL(name, href).href;
        waiting.push(href.endsWith(".ts") ? next.replace(/\.js$/, ".ts") : next);
        continue;
      }
      packages.add(name);
      const followed = inside(name);
      if (followed) waiting.push(followed);
    }
  }
  return { files, packages, openEnded: open };
}

const source = (name: string) => new URL(`../src/${name}`, import.meta.url);

describe("what the entry points load", () => {
  it("the keyholder: nothing but this package's own code", async () => {
    const { files, packages, openEnded } = await load(source("keyholder.ts"));
    assert.ok(files.size > 10);
    assert.deepEqual([[...packages], openEnded], [[], []]);
    // None of the application's side either: a phone has no use for a store, an executor or an agent.
    for (const other of ["vault.ts", "calls.ts", "mount.ts", "store.ts", "executor.ts", "file.ts"]) {
      assert.ok(![...files.keys()].some((href) => href.endsWith(`/src/${other}`)), other);
    }
  });

  it("the main entry: the agent framework and zod, and nothing of Node, all the way down", async () => {
    const own = await load(source("index.ts"));
    assert.deepEqual([[...own.packages].sort(), own.openEnded], [["glove-core/core", "zod"], []]);
    const all = await load(source("index.ts"), (name) => name.startsWith("glove-core/") ? import.meta.resolve(name) : undefined);
    assert.ok(all.files.size > own.files.size);
    // `effect` is what the agent framework runs on. It is made for browsers too.
    assert.deepEqual([...all.packages].filter((name) => !["zod", "effect"].includes(name) && !name.startsWith("glove-core/")), []);
  });

  it("the way over HTTP: nothing but this package's own code, and none of the vault's", async () => {
    const { files, packages, openEnded } = await load(source("http.ts"));
    assert.deepEqual([[...packages], openEnded], [[], []]);
    assert.deepEqual([...files.keys()].map((href) => href.split("/src/")[1]).sort(), ["canonical.ts", "errors.ts", "http.ts", "timers.ts"]);
  });

  it("the executor's program: Node's own modules, and the handlers it was started with", async () => {
    const { packages, openEnded } = await load(source("executor-child.ts"));
    assert.ok(packages.size > 5);
    assert.deepEqual([...packages].filter((name) => !name.startsWith("node:")), []);
    assert.deepEqual(openEnded, ["executor/handlers.ts"]);
  });

  it("all but the executor and the files: no name that only Node has", async () => {
    for (const entry of ["index.ts", "keyholder.ts", "http.ts"]) {
      for (const [href, names] of (await load(source(entry))).files) {
        for (const name of ["process", "Buffer", "require", "setImmediate", "global", "NodeJS", "__dirname"]) assert.ok(!names.has(name), `${name} in ${href}`);
      }
    }
  });
});
