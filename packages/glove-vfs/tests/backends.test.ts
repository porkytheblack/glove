import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm as rmDir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostDirectory, inMemoryFs, liveDirectory, mountFs, toBytes, toText, withAccess, withMeta } from "../src/index";
import { runVfsConformance } from "../src/testing";

test("the in-memory backend is contract-conformant", async () => {
  const passed = await runVfsConformance(() => inMemoryFs());
  assert.ok(passed.length >= 15, `only ${passed.length} checks ran`);
});

test("a host directory overlay is contract-conformant", async () => {
  const roots: string[] = [];
  try {
    await runVfsConformance(async () => {
      const root = await mkdtemp(join(tmpdir(), "glove-vfs-"));
      roots.push(root);
      return hostDirectory(root);
    });
  } finally {
    for (const root of roots) await rmDir(root, { recursive: true, force: true });
  }
});

/** A directory on disk with these files, for as long as `use` takes. */
async function onDisk(files: Record<string, string>, use: (root: string) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), "glove-vfs-"));
  const root = join(parent, "root");
  try {
    await mkdir(root);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await use(root);
  } finally {
    await rmDir(parent, { recursive: true, force: true });
  }
}

test("a live directory is contract-conformant", async () => {
  await onDisk({}, async (root) => {
    await runVfsConformance(async () => liveDirectory(await mkdtemp(join(root, "tree-"))));
  });
});

test("a live directory has each change on disk at once, and leaves nothing beside it", async () => {
  await onDisk({ "run.sh": "echo one" }, async (root) => {
    await chmod(join(root, "run.sh"), 0o755);
    const live = liveDirectory(root);
    await live.write("/run.sh", toBytes("echo two"));
    await live.write("/notes/today.md", toBytes("Call Sam."));
    assert.equal(await readFile(join(root, "run.sh"), "utf8"), "echo two");
    assert.equal((await stat(join(root, "run.sh"))).mode & 0o777, 0o755);
    assert.deepEqual(await readdir(join(root, "notes")), ["today.md"]);

    // Somebody else changes it, or is in the middle of that.
    await writeFile(join(root, "notes", "today.md"), "Call Ann.");
    await writeFile(join(root, `.${crypto.randomUUID()}.unfinished`), "Call An");
    assert.equal(toText(await live.read("/notes/today.md")), "Call Ann.");
    assert.deepEqual(await live.files(), ["/notes/today.md", "/run.sh"]);
    await live.rm("/notes");
    assert.deepEqual((await live.list("/")).map(({ name }) => name), ["run.sh"]);
  });
});

test("no link leads out of a directory, and one that leads up ends", async () => {
  await onDisk({ "a/x.txt": "x", "b.txt": "b" }, async (root) => {
    await symlink(join(root, ".."), join(root, "out"));
    await symlink(join(root, "..", "new.txt"), join(root, "nowhere"));
    await symlink("..", join(root, "a", "up"));
    await symlink("a", join(root, "linked"));
    for (const fs of [liveDirectory(root), hostDirectory(root)]) {
      assert.deepEqual(await fs.files(), ["/a/x.txt", "/b.txt"]);
      assert.deepEqual((await fs.list("/")).map(({ name }) => name), ["a", "linked", "b.txt"]);
      assert.equal(toText(await fs.read("/linked/x.txt")), "x");
      await assert.rejects(fs.read("/out/other.txt"), /outside the host directory/);
    }
    await assert.rejects(liveDirectory(root).write("/out/c.txt", toBytes("c")), /outside the host directory/);

    // What a link without an end stands for is not made at that end.
    const disk = hostDirectory(root);
    await disk.write("/nowhere", toBytes("n"));
    await disk.rm("/linked");
    await disk.commit();
    assert.deepEqual((await readdir(join(root, ".."))).sort(), ["root"]);
    assert.equal(await readFile(join(root, "nowhere"), "utf8"), "n");
    assert.deepEqual(await liveDirectory(root).files(), ["/a/x.txt", "/b.txt", "/nowhere"]);
  });
});

test("what was removed from a host directory stays gone when something else is put in its place", async () => {
  await onDisk({ "out/old.txt": "old", "docs/a.md": "a", "keep.sh": "one" }, async (root) => {
    await chmod(join(root, "keep.sh"), 0o755);
    const disk = hostDirectory(root);
    await disk.rm("/out");
    await disk.mkdir("/out");
    await disk.rm("/docs");
    await disk.write("/docs", toBytes("One file now."));
    await disk.rm("/keep.sh");
    await disk.write("/keep.sh", toBytes("two"));
    assert.deepEqual(await disk.list("/out"), []);
    assert.deepEqual(await disk.files(), ["/docs", "/keep.sh"]);
    assert.deepEqual(disk.pending(), { written: ["/docs", "/keep.sh"], removed: ["/out"] });
    assert.equal(await readFile(join(root, "out", "old.txt"), "utf8"), "old");

    assert.deepEqual(await disk.commit(), { written: ["/docs", "/keep.sh"], removed: ["/out"] });
    assert.deepEqual(await readdir(join(root, "out")), []);
    assert.equal(await readFile(join(root, "docs"), "utf8"), "One file now.");
    assert.equal((await stat(join(root, "keep.sh"))).mode & 0o777, 0o755);
    assert.deepEqual(disk.pending(), { written: [], removed: [] });
  });
});

// Each wrapper is a Vfs in its own right, and a stack of them is where a
// contract quietly stops holding — so every layer runs the same suite.
test("a mounted tree is contract-conformant", async () => {
  await runVfsConformance(() => mountFs([{ at: "/", fs: inMemoryFs() }]));
});

test("a mounted tree with a nested mount is contract-conformant", async () => {
  await runVfsConformance(() =>
    mountFs([
      { at: "/", fs: inMemoryFs() },
      { at: "/memory", fs: inMemoryFs() },
    ]),
  );
});

test("an access-guarded tree is contract-conformant when everything is granted", async () => {
  await runVfsConformance(() => withAccess(inMemoryFs(), { default: "write" }));
});

test("a metadata-bearing tree is contract-conformant", async () => {
  await runVfsConformance(() => withMeta(inMemoryFs()));
});

test("the whole stack together is contract-conformant", async () => {
  await runVfsConformance(() =>
    withAccess(
      withMeta(
        mountFs([
          { at: "/", fs: inMemoryFs() },
          { at: "/memory", fs: inMemoryFs() },
        ]),
        { lexical: true },
      ),
      { default: "write", rules: [{ path: "/corpus", access: "read" }] },
    ),
  );
});
