/**
 * Paths in shell lines decided as the kernel reaches them: a `..` after a
 * link goes up from where the link leads, not from where it sits. And a
 * redirection to a file named like a descriptor (`> 1`, `&> 2`) is a write
 * of that file; only after `>&` or `<&` is a digit or `-` a descriptor.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { shellTool, splitCommand, type Mode, type Verdict } from "../src/index.js";
import { bench, text } from "./core-helpers.js";
import { scratchDir } from "./helpers.js";

const BENCH_RULES = ["shell(node *)", "shell(cd *)", "shell(ls *)"];

const FILES = {
  "a/b/sibling.txt": "inside\n",
  "a/b/keep.txt": "inside\n",
  "c/d/file.txt": "inside\n",
  "c/x.txt": "inside\n",
  "notes.txt": "notes\n",
};

/** A project with `a/b/link` → `<outside>/deep/x`, and `a/in` → `c/d` (a link that stays inside). */
function rig(mode: Mode, rules: { allow?: string[]; ask?: string[]; deny?: string[] } = { allow: BENCH_RULES }) {
  const outside = scratchDir("lether-links-out-");
  mkdirSync(join(outside, "deep/x"), { recursive: true });
  writeFileSync(join(outside, "deep/sibling.txt"), "outside\n");
  const { root, session, gateway, call, thread } = bench(FILES, { mode, rules });
  symlinkSync(join(outside, "deep/x"), join(root, "a/b/link"));
  symlinkSync(join(root, "c/d"), join(root, "a/in"));
  const shell = shellTool(session, thread);
  const decide = (command: string): Verdict => {
    const shape = shell.describe!({ command }) as { env?: Record<string, string | undefined> };
    return session.policyFor(thread).decide({ ...shape, tool: "shell", kind: "shell" });
  };
  const run = async (command: string) => {
    const out = text(await call(shell, { command }));
    return { out, ran: gateway.records.at(-1)!.decision === "allow" };
  };
  return { root, outside, decide, run };
}

test("links: `..` after a link out of the project reads from where the link leads, so it is not read unasked", async () => {
  for (const mode of ["default", "plan", "accept-edits"] as const) {
    const { decide } = rig(mode);
    for (const command of [
      "cat a/b/link/../sibling.txt", "head -n 1 a/b/link/../sibling.txt", "wc -l a/b/link/../sibling.txt", "stat a/b/link/..", "cat a/b/link/../../deep/sibling.txt",
      "cat a/b/link/../sibling.tx[t]", "cd a/b/link/.. && cat sibling.txt", "grep -r inside a/b/link/..",
    ]) {
      assert.notEqual(decide(command).decision, "allow", `${mode}: ${command}`);
    }
    // The same files named without the link, and `..` that never crosses a link, are still project reads.
    for (const command of ["cat a/b/sibling.txt", "cat a/b/../b/keep.txt", "cat a/b/keep.txt"]) {
      assert.equal(decide(command).decision, "allow", `${mode}: ${command}`);
    }
  }
  const { run } = rig("default");
  const read = await run("cat a/b/link/../sibling.txt");
  assert.ok(!read.ran, read.out);
  assert.doesNotMatch(read.out, /outside/);
});

test("links: `..` after a link that stays inside goes up from its target, and is decided there", () => {
  const { decide } = rig("default", { allow: BENCH_RULES, deny: ["read(c/x.txt)"] });
  // a/in → c/d, so a/in/../x.txt is c/x.txt, not a/x.txt.
  assert.equal(decide("cat a/in/../x.txt").decision, "deny");
  assert.equal(decide("cat a/in/file.txt").decision, "allow");
});

test("links: a redirection through `..` after a link out of the project is not a project edit", async () => {
  const { decide, run, outside, root } = rig("accept-edits");
  for (const command of ["echo hi > a/b/link/../new.txt", "echo hi >> a/b/link/../sibling.txt", "cat < a/b/link/../sibling.txt", "echo hi > a/b/link/../../deep/new.txt", "cd a && echo hi > b/link/../new.txt"]) {
    assert.notEqual(decide(command).decision, "allow", command);
  }
  // Not yet there, reached through existing ancestors inside the project: still an edit of the project.
  assert.equal(decide("echo hi > a/b/new/../new.txt").decision, "allow");
  assert.equal(decide("echo hi > a/b/../b/new.txt").decision, "allow");
  assert.equal(decide("echo hi > a/b/new.txt").decision, "allow");
  const write = await run("echo hi > a/b/link/../new.txt");
  assert.ok(!write.ran, write.out);
  assert.ok(!existsSync(join(outside, "deep/new.txt")));
  assert.ok(!existsSync(join(root, "a/b/new.txt")));
  // In plan and default mode the same line is not allowed either.
  assert.notEqual(rig("default").decide("echo hi > a/b/link/../new.txt").decision, "allow");
  assert.notEqual(rig("plan").decide("echo hi > a/b/link/../new.txt").decision, "allow");
});

test("links: a redirection through `..` after a link that stays inside is decided as the file it reaches", () => {
  const { decide } = rig("accept-edits", { allow: BENCH_RULES, deny: ["edit(c/**)"] });
  assert.equal(decide("echo hi > a/in/../new.txt").decision, "deny");
});

test("redirect: a file named with digits or `-` after >, >>, &>, < is a file; only after >& or <& is it a descriptor", async () => {
  for (const mode of ["default", "plan"] as const) {
    const { decide } = rig(mode);
    for (const command of ["echo hi > 1", "echo hi &> 2", "echo hi >> 12", "echo hi > -", "echo hi &>> 3", "echo hi >| 1", "echo hi > 1-", "echo hi 2> 1"]) {
      assert.notEqual(decide(command).decision, "allow", `${mode}: ${command}`);
    }
    // Duplicating or closing a descriptor writes no file.
    for (const command of ["echo hi >&2", "echo hi 2>&1", "echo hi 1>&2", "echo hi >&-", "echo hi 2>&-", "echo hi 3<&0", "echo hi 2>&1-", "echo hi > /dev/null", "echo hi 2>/dev/null"]) {
      assert.equal(decide(command).decision, "allow", `${mode}: ${command}`);
    }
    // `>& file` with a name that is not a descriptor writes the file.
    assert.notEqual(decide("echo hi >& out.txt").decision, "allow", `${mode}: >& file`);
  }
  // `cat < 1` reads the project file 1: decided as a read of it, which a deny rule catches.
  assert.equal(rig("plan", { allow: BENCH_RULES, deny: ["read(1)"] }).decide("cat < 1").decision, "deny");
  assert.equal(rig("plan").decide("cat < notes.txt").decision, "allow");
  const parsed = splitCommand("echo hi > 1").parts[0]!;
  assert.deepEqual(parsed.redirects.map(({ op, target }) => [op, target]), [[">", "1"]]);
  const { run, root } = rig("default");
  const made = await run("echo hi > 1");
  assert.ok(!made.ran, made.out);
  assert.ok(!existsSync(join(root, "1")));
  const both = await run("echo hi &> 2");
  assert.ok(!both.ran, both.out);
  assert.ok(!existsSync(join(root, "2")));
});
