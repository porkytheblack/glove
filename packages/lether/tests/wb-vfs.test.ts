import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { toBytes, toText } from "glove-vfs";
import { runVfsConformance } from "glove-vfs/testing";
import { HostWorkbench, workbenchFs } from "../src/workbench/index.js";
import { tempProject, tempState } from "./helpers.js";

test("workbenchFs passes the glove-vfs conformance suite", async () => {
  const passed = await runVfsConformance(() => workbenchFs(mkdtempSync(join(tmpdir(), "lether-vfs-")), { access: false }));
  assert.ok(passed.length >= 15, passed.join(", "));
  // And with the default fence on, which must not get in the way of ordinary files.
  await runVfsConformance(() => workbenchFs(mkdtempSync(join(tmpdir(), "lether-vfs-"))));
});

test("writes reach the disk at once, where a command can see them", async () => {
  const root = tempProject({ "a.txt": "a\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const fs = workbenchFs(bench);
  await fs.write("/src/new.ts", toBytes("export const x = 1;\n"));
  assert.equal(readFileSync(join(root, "src/new.ts"), "utf8"), "export const x = 1;\n");
  assert.equal((await bench.exec("cat src/new.ts")).output, "export const x = 1;\n");
  assert.equal(toText(await fs.read("/a.txt")), "a\n");
});

test("links that leave the checkout are refused", async () => {
  const outside = mkdtempSync(join(tmpdir(), "lether-outside-"));
  writeFileSync(join(outside, "secret.txt"), "s\n");
  const root = tempProject({ "a.txt": "a\n" }, { git: false });
  symlinkSync(outside, join(root, "out"));
  symlinkSync(join(outside, "secret.txt"), join(root, "leak.txt"));
  symlinkSync(join(outside, "missing.txt"), join(root, "dangling.txt"));
  const fs = workbenchFs(root, { access: false });
  await assert.rejects(fs.read("/out/secret.txt"), /leaves the checkout/);
  await assert.rejects(fs.read("/leak.txt"), /leaves the checkout/);
  await assert.rejects(fs.write("/out/new.txt", toBytes("x")), /leaves the checkout/);
  await assert.rejects(fs.write("/dangling.txt", toBytes("x")), /is a link/);
  await assert.rejects(fs.read("/../etc/passwd"));
  assert.deepEqual((await fs.list("/")).map((entry) => entry.name), ["a.txt"], "links out are not listed");
  await fs.rm("/out");
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "s\n", "removing a link leaves its target");
});

test("the default policy hides .env files, keys and git internals", async () => {
  const root = tempProject({ ".env": "TOKEN=x\n", ".env.local": "y\n", ".env.example": "TOKEN=\n", "certs/server.pem": "k\n", "src/a.ts": "a\n" });
  mkdirSync(join(root, "deep/.ssh"), { recursive: true });
  writeFileSync(join(root, "deep/.ssh/id_ed25519"), "k\n");
  const fs = workbenchFs(root);
  await assert.rejects(fs.read("/.env"), /environment files hold secrets/);
  await assert.rejects(fs.read("/.env.local"));
  assert.equal(toText(await fs.read("/.env.example")), "TOKEN=\n");
  await assert.rejects(fs.read("/certs/server.pem"));
  await assert.rejects(fs.read("/deep/.ssh/id_ed25519"));
  await assert.rejects(fs.read("/.git/config"), /git internals/);
  await assert.rejects(fs.write("/.git/hooks/pre-commit", toBytes("x")));
  await assert.rejects(fs.write("/.env", toBytes("x")));
  const names = (await fs.list("/")).map((entry) => entry.name);
  assert.ok(!names.includes(".env") && !names.includes(".git") && names.includes("src") && names.includes(".env.example"), names.join(","));
  assert.equal(toText(await fs.read("/src/a.ts")), "a\n");
});
