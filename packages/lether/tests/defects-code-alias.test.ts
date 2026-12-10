import assert from "node:assert/strict";
import test from "node:test";
import { parseSource } from "../src/code/parse.js";
import { codeService } from "../src/code/service.js";
import { codeTool, type CodeInput } from "../src/code/tool.js";
import { Session } from "../src/session.js";
import { tempProject, tempState } from "./helpers.js";

/** A barrel that re-exports under other names, and one that passes names through. */
const BARREL: Record<string, string> = {
  "package.json": JSON.stringify({ name: "barrel", type: "module" }),
  "src/math.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\nexport const PI = 3.14;\n",
  "src/logger.ts": "export default function createLogger(name: string) {\n  return { name };\n}\n",
  "src/local.ts": "const secretSauce = 42;\nexport { secretSauce as sauce };\n",
  "src/inner.ts": "export { add } from \"./math.js\";\n",
  "src/index.ts": [
    "export { add as plus } from \"./math.js\";",
    "export { default as makeLogger } from \"./logger.js\";",
    "export * as math from \"./math.js\";",
    "export { add as sum } from \"./inner.js\";",
    "",
  ].join("\n"),
  "src/use.ts": "import { plus, sauce } from \"./index.js\";\nexport const three = plus(1, 2) + sauce;\n",
};

function setup() {
  const session = new Session({ root: tempProject(BARREL), stateDir: tempState() });
  const service = codeService(session, {});
  const tool = codeTool(session, session.root, service);
  return { service, run: (input: CodeInput) => tool.run(input) };
}

test("the parser records exported aliases: local, re-exported, default and namespace", async () => {
  const index = await parseSource("src/index.ts", BARREL["src/index.ts"]!);
  assert.deepEqual(index!.aliases, [
    { name: "plus", target: "add", source: "./math.js", line: 1 },
    { name: "makeLogger", target: "default", source: "./logger.js", line: 2 },
    { name: "math", target: "*", source: "./math.js", line: 3 },
    { name: "sum", target: "add", source: "./inner.js", line: 4 },
  ]);
  assert.deepEqual((await parseSource("src/local.ts", BARREL["src/local.ts"]!))!.aliases, [{ name: "sauce", target: "secretSauce", line: 2 }]);
  assert.deepEqual((await parseSource("src/logger.ts", BARREL["src/logger.ts"]!))!.aliases, [{ name: "default", target: "createLogger", line: 1 }]);
});

test("definition of an exported alias leads to what it names, and says it is an alias", async () => {
  const { service, run } = setup();
  try {
    const plus = await run({ op: "definition", symbol: "plus" });
    assert.equal(plus.ok, true);
    assert.match(plus.text, /plus is an exported alias:\nsrc\/index\.ts:1 exports add as plus from \.\/math\.js\.\n {2}src\/math\.ts:1 function add: function add\(a: number, b: number\): number/);
    assert.doesNotMatch(plus.text, /No definition named/);

    const sauce = await run({ op: "definition", symbol: "sauce" });
    assert.match(sauce.text, /src\/local\.ts:2 exports secretSauce as sauce\.\n {2}src\/local\.ts:1 const secretSauce/);

    const logger = await run({ op: "definition", symbol: "makeLogger" });
    assert.match(logger.text, /src\/index\.ts:2 exports the default export as makeLogger from \.\/logger\.js\.\nsrc\/logger\.ts:1 exports createLogger as default\.\n {2}src\/logger\.ts:1 function createLogger/);

    const ns = await run({ op: "definition", symbol: "math" });
    assert.match(ns.text, /src\/index\.ts:3 exports the whole module as math from \.\/math\.js\.\nmath is the module src\/math\.ts/);

    // Through a barrel that passes the name on unchanged.
    const sum = await run({ op: "definition", symbol: "sum" });
    assert.match(sum.text, /src\/index\.ts:4 exports add as sum from \.\/inner\.js\.\n {2}src\/math\.ts:1 function add/);

    const refs = await run({ op: "references", symbol: "plus" });
    assert.match(refs.text, /src\/use\.ts:2/);
    assert.match(refs.text, /plus is an exported alias:\nsrc\/index\.ts:1 exports add as plus from \.\/math\.js\.\n {2}src\/math\.ts:1 function add/);
  } finally {
    await service.dispose();
  }
});
