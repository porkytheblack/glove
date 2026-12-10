import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HostWorkbench, countTestCases, createLether, inspectChangeFully, type LetherOptions } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";

async function inspect(files: Record<string, string>, change: (root: string) => void) {
  const root = tempProject(files);
  const workbench = new HostWorkbench({ root, stateDir: tempState() });
  const before = await workbench.treeOid();
  change(root);
  const after = await workbench.treeOid();
  return inspectChangeFully(workbench, before, after, await workbench.changedBetween(before, after));
}

const TWO_TESTS = "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\n\ntest(\"one\", () => {\n  assert.equal(1, 1);\n});\n\ntest(\"two\", () => {\n  assert.equal(2, 2);\n});\n";

test("a test file rewritten without one of its tests is flagged", async () => {
  const result = await inspect({ "test/a.test.js": TWO_TESTS }, (root) => {
    writeFileSync(join(root, "test/a.test.js"), "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\n\ntest(\"one\", () => {\n  assert.equal(1, 1);\n});\n");
  });
  assert.deepEqual(result.flags.map((flag) => flag.detail), ["test/a.test.js: 1 test case removed (2 before, 1 after)"]);
});

test("a new test file, and tests added to one, are not flagged", async () => {
  const result = await inspect({ "test/a.test.js": TWO_TESTS, "src/a.js": "export const a = 1;\n" }, (root) => {
    writeFileSync(join(root, "test/a.test.js"), `${TWO_TESTS}\ntest("three", () => {\n  assert.equal(3, 3);\n});\n`);
    writeFileSync(join(root, "test/b.test.js"), TWO_TESTS);
    writeFileSync(join(root, "src/a.js"), "export const a = 2;\n");
  });
  assert.deepEqual(result.flags, []);
  assert.deepEqual(result.assertions, []);
  assert.equal(result.sourceChanged, true);
});

test("a changed expected value is an assertion change", async () => {
  const result = await inspect({ "test/a.test.js": TWO_TESTS }, (root) => {
    writeFileSync(join(root, "test/a.test.js"), TWO_TESTS.replace("assert.equal(2, 2)", "assert.equal(2, 3)"));
  });
  assert.deepEqual(result.assertions, [{ path: "test/a.test.js", count: 1 }]);
  assert.equal(result.sourceChanged, false);
});

test("renaming the function an assertion calls is not an assertion change", async () => {
  const before = "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { fmt } from \"../src/a.js\";\n\ntest(\"fmt\", () => {\n  assert.equal(fmt(5), \"$0.05\");\n});\n";
  const result = await inspect({ "test/a.test.js": before }, (root) => {
    writeFileSync(join(root, "test/a.test.js"), before.replaceAll("fmt", "formatPrice"));
  });
  assert.deepEqual(result.assertions, []);
  assert.deepEqual(result.flags, []);
});

test("test cases are counted in each language", () => {
  assert.equal(countTestCases("a.test.ts", "describe('x', () => {\n  it('a', () => {});\n  it.skip('b', () => {});\n  test.each([1, 2])('c %d', () => {});\n});\nconst y = split('z');\n"), 4);
  assert.equal(countTestCases("tests/test_a.py", "class TestA:\n    def test_one(self):\n        pass\n    async def test_two(self):\n        pass\n    def helper(self):\n        pass\n"), 3);
  assert.equal(countTestCases("a_test.go", "func TestA(t *testing.T) {}\nfunc helper() {}\nfunc TestB(t *testing.T) {}\n"), 2);
  assert.equal(countTestCases("src/lib.rs", "#[test]\nfn a() {}\n#[tokio::test]\nasync fn b() {}\n"), 2);
});

/** The thread changes what the test expects and the code in the same turn, verifies, and ends. */
const changeBoth: Step[] = [
  { call: "read", input: { path: "src/sum.js" } },
  { call: "read", input: { path: "test/sum.test.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "b - a" } },
  { call: "edit", input: { path: "test/sum.test.js", old: "assert.equal(sum(2, 3), 5);", new: "assert.equal(sum(2, 3), 1);" } },
  { call: "verify", input: {} },
];

function lether(model: ScriptedModel, options: Partial<LetherOptions> = {}) {
  const root = tempProject(BUGGY_PROJECT);
  const agent = createLether({
    root, stateDir: tempState(), model, mode: "accept-edits",
    rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" }, ...options,
  });
  return { root, agent };
}

test("standard: an assertion changed with the code is listed, and the gate passes", async (t) => {
  const model = new ScriptedModel({ root: [...changeBoth, { say: "Done." }] });
  const { agent } = lether(model);
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 0);
  assert.deepEqual(agent.flags().map((flag) => flag.kind), ["assertion-changed"]);
  assert.match(result.report, /Checks weakened or changed:\n- assertions changed in test\/sum\.test\.js \(1 line\)/);
});

test("strict: a new flag holds the gate once, and the stated reason is carried in the report", async (t) => {
  const model = new ScriptedModel({
    root: [
      ...changeBoth,
      { say: "Done." },
      { say: "The test expected the old behaviour.\nReason: the spec now defines sum as b - a." },
    ],
  });
  const { agent } = lether(model, { gate: { strictness: "strict" } });
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  const held = model.seenBy("root").at(-1)!.transcript;
  assert.match(held, /This turn weakened or changed checks:\n\s+assertions changed in test\/sum\.test\.js/);
  assert.equal(agent.flags()[0]!.reason, "the spec now defines sum as b - a.");
  assert.match(result.report, /assertions changed in test\/sum\.test\.js .* — reason: the spec now defines sum as b - a\./);
});

test("strict: a change undone after the hold is reported as undone", async (t) => {
  const model = new ScriptedModel({
    root: [
      ...changeBoth,
      { say: "Done." },
      { call: "edit", input: { path: "test/sum.test.js", old: "assert.equal(sum(2, 3), 1);", new: "assert.equal(sum(2, 3), 5);" } },
      { call: "edit", input: { path: "src/sum.js", old: "b - a", new: "a + b" } },
      { call: "verify", input: {} },
      { say: "Put the test back and fixed sum instead." },
    ],
  });
  const { agent } = lether(model, { gate: { strictness: "strict" } });
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  assert.equal(agent.flags()[0]!.reason, "undone in the same turn");
});
