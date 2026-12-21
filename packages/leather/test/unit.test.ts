import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { bashDecision, isReadOnlyCommand } from "../src/config.js";
import { OutsideWorkspaceError, Workspace } from "../src/workspace.js";

describe("isReadOnlyCommand", () => {
  for (const command of ["ls -la", "git status", "git diff HEAD~1", "git log --oneline | head -5", "rg foo src", "cat a.txt && wc -l b.txt", "sed -n 1,20p x.ts", "find . -name '*.ts'", "git branch"]) {
    test(`reads: ${command}`, () => assert.equal(isReadOnlyCommand(command), true));
  }
  for (const command of ["rm -rf build", "echo hi > out.txt", "cat a | tee b", "git commit -m x", "git push", "git branch -D main", "npm install", "sed -i s/a/b/ f", "find . -delete", "find . -exec rm {} ;", "ls $(rm x)", "ls `rm x`", "git diff --output=x", "node script.js", ""]) {
    test(`writes: ${JSON.stringify(command)}`, () => assert.equal(isReadOnlyCommand(command), false));
  }
});

describe("bashDecision", () => {
  test("defaults: read-only runs, the rest asks", () => {
    assert.equal(bashDecision({}, "git status"), "allow");
    assert.equal(bashDecision({}, "npm test"), "ask");
  });
  test("one decision for everything, but deny stays deny and reads still run under ask", () => {
    assert.equal(bashDecision({ permission: { bash: "allow" } }, "npm test"), "allow");
    assert.equal(bashDecision({ permission: { bash: "ask" } }, "ls"), "allow");
    assert.equal(bashDecision({ permission: { bash: "deny" } }, "ls"), "deny");
  });
  test("the most specific pattern wins", () => {
    const config = { permission: { bash: { "*": "allow" as const, "git push*": "ask" as const, "git push --force*": "deny" as const } } };
    assert.equal(bashDecision(config, "npm test"), "allow");
    assert.equal(bashDecision(config, "git push origin main"), "ask");
    assert.equal(bashDecision(config, "git push --force origin main"), "deny");
  });
  test("a catch-all ask never makes a read ask; a specific pattern can", () => {
    assert.equal(bashDecision({ permission: { bash: { "*": "ask" } } }, "cat secrets.txt"), "allow");
    assert.equal(bashDecision({ permission: { bash: { "cat *": "ask" } } }, "cat secrets.txt"), "ask");
  });
});

describe("Workspace", async () => {
  const base = await mkdtemp(join(tmpdir(), "leather-ws-"));
  after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project");
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(base, "outside.txt"), "secret");
  await symlink(join(base, "outside.txt"), join(root, "link-out"));
  await symlink(base, join(root, "dir-out"));
  const ws = await Workspace.open(root);

  test("resolves paths inside, existing or not", async () => {
    assert.equal(await ws.resolve("src"), join(root, "src"));
    assert.equal(await ws.resolve("src/new/file.ts"), join(root, "src", "new", "file.ts"));
    assert.equal(await ws.resolve(join(root, "src")), join(root, "src"));
  });
  test("refuses paths that leave the project", async () => {
    await assert.rejects(ws.resolve("../outside.txt"), OutsideWorkspaceError);
    await assert.rejects(ws.resolve("/etc/passwd"), OutsideWorkspaceError);
    await assert.rejects(ws.resolve("src/../../outside.txt"), OutsideWorkspaceError);
  });
  test("refuses symlinks that point outside, and new files under them", async () => {
    await assert.rejects(ws.resolve("link-out"), OutsideWorkspaceError);
    await assert.rejects(ws.resolve("dir-out/outside.txt"), OutsideWorkspaceError);
    await assert.rejects(ws.resolve("dir-out/new.txt"), OutsideWorkspaceError);
  });
});
