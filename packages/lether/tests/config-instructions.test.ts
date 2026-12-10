import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { findNestedInstructionDirs, loadInstructions, onlyPointsAt } from "../src/config/index.js";
import { projectIn, tempHome, writeFiles } from "./config-helpers.js";

test("root and ancestor files load outermost first, up to home", () => {
  const home = tempHome({ "AGENTS.md": "home rules", "work/CLAUDE.md": "work rules", "elsewhere/AGENTS.md": "not an ancestor" });
  const root = projectIn(home, "work/app", { "AGENTS.md": "app rules", "src/AGENTS.md": "nested, later" });
  const loaded = loadInstructions({ root, home });
  assert.deepEqual(loaded.files.map((file) => file.path), ["~/AGENTS.md", "~/work/CLAUDE.md", "AGENTS.md"]);
  assert.match(loaded.text, /<instructions file="~\/AGENTS.md">\nhome rules\n<\/instructions>\n\n<instructions file="~\/work\/CLAUDE.md">/);
  assert.doesNotMatch(loaded.text, /nested, later|not an ancestor/);
});

test("a file that only points at its sibling is dropped; real content in both is kept", () => {
  const home = tempHome();
  const pointer = projectIn(home, "a", { "AGENTS.md": "# Rules\nUse pnpm.", "CLAUDE.md": "# Claude\n\n@AGENTS.md\n" });
  const loaded = loadInstructions({ root: pointer, home });
  assert.deepEqual(loaded.files.map((file) => file.path), ["AGENTS.md"]);
  assert.match(loaded.notes.join("\n"), /CLAUDE\.md only points at AGENTS\.md; dropped/);

  const reverse = projectIn(home, "b", { "AGENTS.md": "See CLAUDE.md.", "CLAUDE.md": "Use yarn." });
  assert.deepEqual(loadInstructions({ root: reverse, home }).files.map((file) => file.path), ["CLAUDE.md"]);

  const both = projectIn(home, "c", { "AGENTS.md": "Use pnpm.", "CLAUDE.md": "Also read AGENTS.md, and never touch vendor/." });
  assert.deepEqual(loadInstructions({ root: both, home }).files.map((file) => file.path), ["AGENTS.md", "CLAUDE.md"]);

  const linked = projectIn(home, "d", { "AGENTS.md": "Use bun." });
  symlinkSync("AGENTS.md", join(linked, "CLAUDE.md"));
  assert.deepEqual(loadInstructions({ root: linked, home }).files.map((file) => file.path), ["AGENTS.md"]);

  assert.equal(onlyPointsAt("Read [AGENTS.md](./AGENTS.md) first.", "AGENTS.md"), true);
  assert.equal(onlyPointsAt("Read AGENTS.md and docs/style.md.", "AGENTS.md"), false);
});

test("@imports are followed inside the project to a fixed depth and refused outside it", () => {
  const home = tempHome({ "private.md": "home secret notes" });
  const chain: Record<string, string> = {};
  for (let i = 1; i <= 7; i++) chain[`docs/level${i}.md`] = `level ${i}\n@./level${i + 1}.md`;
  const root = projectIn(home, "proj", {
    "AGENTS.md": [
      "Main rules. Ask @maintainer before releasing.",
      "@docs/style.md",
      "@~/private.md and @../outside.md",
      "```",
      "@docs/in-code.md",
      "```",
      "Inline `@docs/in-code.md` is code too.",
      "@docs/level1.md",
    ].join("\n"),
    "docs/style.md": "Two-space indent. @AGENTS.md",
    "docs/in-code.md": "SHOULD NOT LOAD",
    ...chain,
  });
  writeFiles(home, { "outside.md": "outside text" });
  const loaded = loadInstructions({ root, home });
  const paths = loaded.files.map((file) => file.path);
  assert.deepEqual(paths.slice(0, 3), ["AGENTS.md", "docs/style.md", "docs/level1.md"]);
  assert.equal(loaded.files[1]!.importedBy, "AGENTS.md");
  assert.ok(paths.includes("docs/level5.md"));
  assert.ok(!paths.includes("docs/level6.md"), "the chain stops five imports deep");
  assert.doesNotMatch(loaded.text, /home secret notes|outside text|SHOULD NOT LOAD/);
  const notes = loaded.notes.join("\n");
  assert.match(notes, /@~\/private\.md leaves the project and was not followed/);
  assert.match(notes, /@\.\.\/outside\.md leaves the project/);
  assert.match(notes, /deeper than 5 levels/);
  assert.equal(paths.filter((path) => path === "AGENTS.md").length, 1, "a cycle loads each file once");
});

test("nested instruction directories are found, ignored ones skipped", () => {
  const home = tempHome();
  const root = projectIn(home, "mono", {
    "AGENTS.md": "root",
    "packages/api/AGENTS.md": "api",
    "packages/web/CLAUDE.md": "web",
    "node_modules/dep/AGENTS.md": "dep",
    ".gitignore": "node_modules\nbuild\n",
    "build/AGENTS.md": "built",
  });
  writeFiles(root, { "packages/new/AGENTS.md": "untracked but not ignored" });
  assert.deepEqual(findNestedInstructionDirs(root).dirs, ["packages/api", "packages/new", "packages/web"]);
  const plain = tempHome({ "AGENTS.md": "x", "lib/AGENTS.md": "y", ".hidden/AGENTS.md": "z", "node_modules/a/CLAUDE.md": "w" });
  assert.deepEqual(findNestedInstructionDirs(plain).dirs, ["lib"]);
});
