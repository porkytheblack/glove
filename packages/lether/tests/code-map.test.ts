import assert from "node:assert/strict";
import test from "node:test";
import { pageRank, resolveImport } from "../src/code/repo-map.js";
import { CodeService } from "../src/code/service.js";
import { Session } from "../src/session.js";
import { TS_WORKSPACE } from "./code-helpers.js";
import { tempProject, tempState } from "./helpers.js";

const fileOrder = (text: string) => text.split("\n").filter((line) => /^\S/.test(line) && !line.startsWith("<") && !line.startsWith("(")).map((line) => line.split(/\s/)[0]!);

test("the map ranks files by the import graph and shows their main symbols", async () => {
  const session = new Session({ root: tempProject(TS_WORKSPACE), stateDir: tempState() });
  const service = new CodeService(session);
  try {
    const map = await service.map(".", { focus: [] });
    assert.equal(map.files, 7);
    assert.equal(map.partial, false);
    const order = fileOrder(map.text);
    assert.equal(order.length, 7);
    // database.ts is reached through the db package's index from the api package; nothing imports the CLI.
    assert.ok(order.indexOf("packages/db/src/database.ts") < order.indexOf("packages/api/src/cli.tsx"), order.join("\n"));
    assert.ok(order.indexOf("packages/api/src/util.ts") < order.indexOf("packages/api/src/routes.ts"), order.join("\n"));
    assert.match(map.text, /packages\/api\/src\/refunds\/service\.ts {2}\(imported by 1\)\n {2}class RefundService :4\n {4}create\(id: string, amount: number\): \{ id: string; amount: number \} :8\n {2}function createRefund\(id: string, amount: number\) :14/);
    assert.match(map.text, /packages\/db\/src\/database\.ts {2}\(imported by 1\)/, "a workspace package name resolves to its source");

    const api = await service.map("packages/api/src", { focus: [] });
    assert.equal(api.files, 5);
    assert.ok(!api.text.includes("packages/db/"), "only the directory asked for");
  } finally {
    await service.dispose();
  }
});

test("the focus set lifts files near the current work, and the budget is kept", async () => {
  const session = new Session({ root: tempProject(TS_WORKSPACE), stateDir: tempState() });
  const service = new CodeService(session);
  try {
    session.noteFocus("packages/api/src/cli.tsx");
    const focused = await service.map(".");
    assert.equal(fileOrder(focused.text)[0], "packages/api/src/cli.tsx");
    assert.match(focused.text, /cli\.tsx {2}\[focus\]/);

    const small = await service.map(".", { budgetTokens: 120, focus: [] });
    assert.ok(small.text.length <= 120 * 4 + 200, `${small.text.length} characters`);
    assert.ok(small.shown < 7);
    assert.match(small.text, /\(\d+ more files?[:;]/);

    const hidden = await service.map(".", { focus: [], visible: (path) => !path.startsWith("packages/db/") });
    assert.ok(!hidden.text.includes("packages/db/"));
  } finally {
    await service.dispose();
  }
});

test("import resolution for TypeScript, Python, Go and Rust", () => {
  const files = new Set(["src/a.ts", "src/b/index.ts", "pkg/__init__.py", "pkg/mod.py", "pkg/sub/x.py", "internal/cart/cart.go", "internal/cart/cart_test.go", "src/geo/mod.rs", "src/util.rs", "packages/db/src/index.ts"]);
  const byDir = new Map([["internal/cart", ["internal/cart/cart.go", "internal/cart/cart_test.go"]]]);
  const aliases = new Map([["@acme/db", "packages/db"], ["example.com/shop", "."]]);
  assert.deepEqual(resolveImport("src/c.ts", { source: "./a.js" }, files), ["src/a.ts"]);
  assert.deepEqual(resolveImport("src/c.ts", { source: "./b" }, files), ["src/b/index.ts"]);
  assert.deepEqual(resolveImport("src/c.ts", { source: "@acme/db" }, files, aliases), ["packages/db/src/index.ts"]);
  assert.deepEqual(resolveImport("src/c.ts", { source: "react" }, files, aliases), []);
  assert.deepEqual(resolveImport("pkg/sub/x.py", { source: "..mod" }, files), ["pkg/mod.py"]);
  assert.deepEqual(resolveImport("main.py", { source: "pkg.sub.x" }, files), ["pkg/sub/x.py"]);
  assert.deepEqual(resolveImport("cmd/main.go", { source: "example.com/shop/internal/cart" }, files, aliases, byDir), ["internal/cart/cart.go"]);
  assert.deepEqual(resolveImport("src/main.rs", { source: "crate::geo::Point" }, files), ["src/geo/mod.rs"]);
  assert.deepEqual(resolveImport("src/geo/mod.rs", { source: "crate::util::helper" }, files), ["src/util.rs"]);
});

test("pageRank favours what many files point at and follows the personalisation", () => {
  const nodes = ["a", "b", "c", "hub"];
  const edges = [{ from: "a", to: "hub", weight: 1 }, { from: "b", to: "hub", weight: 1 }, { from: "c", to: "hub", weight: 1 }];
  const plain = pageRank(nodes, edges, new Map());
  assert.ok(plain.get("hub")! > plain.get("a")!);
  const total = [...plain.values()].reduce((sum, value) => sum + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
  const personal = pageRank(nodes, edges, new Map([["c", 50]]));
  assert.ok(personal.get("c")! > personal.get("a")!);
});
