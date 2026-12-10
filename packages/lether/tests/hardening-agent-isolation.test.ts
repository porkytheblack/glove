import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadAgentFiles } from "../src/compat/index.js";
import { ScriptedModel, tempState } from "./helpers.js";
import { lether, project } from "./threads-helpers.js";

function writeTree(base: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  }
}

test("an agent file's isolation key becomes the kind's isolation, and bad values are reported", async () => {
  const where = project();
  writeTree(where.root, {
    ".claude/agents/fixer.md": "---\nname: fixer\ndescription: Fixes things in a worktree.\nisolation: worktree\n---\nFix it.\n",
    ".claude/agents/sharer.md": "---\nname: sharer\ndescription: Works in place.\nisolation: shared\n---\nGo.\n",
    ".claude/agents/odd.md": "---\nname: odd\ndescription: Bad value.\nisolation: sandbox\n---\nGo.\n",
  });
  const { agents, files } = await loadAgentFiles({ root: where.root, home: tempState(), plugins: [] });
  assert.equal(agents.fixer!.isolation, "worktree");
  assert.equal(agents.sharer!.isolation, "shared");
  assert.equal(agents.odd!.isolation, undefined);
  const odd = files.find((file) => file.name === "odd")!;
  assert.deepEqual(odd.ignored.map((entry) => entry.key), ["isolation"]);
  assert.ok(!files.find((file) => file.name === "fixer")!.ignored.some((entry) => entry.key === "isolation"), "isolation is a known key");
});

test("a thread of a file-defined kind with isolation: worktree works in a worktree when the caller names none", async () => {
  const where = project();
  writeTree(where.root, {
    ".claude/agents/fixer.md": "---\nname: fixer\ndescription: Fixes things in a worktree.\nisolation: worktree\n---\nFix it.\n",
  });
  const { agents } = await loadAgentFiles({ root: where.root, home: tempState(), plugins: [] });
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "fixer", name: "fix", goal: "Read src/sum.js and report." }] } },
      { say: "Done." },
    ],
    th_2: [{ say: "Read it; nothing changed." }],
  });
  const agent = lether(model, where, { agents });
  try {
    await agent.run("Have the fixer look at sum.");
    const thread = agent.session.threads.get("th_2")!;
    assert.equal(thread.isolation, "worktree");
    assert.ok(thread.worktree?.path && thread.worktree.path !== where.root, "the thread has a worktree of its own");
  } finally {
    await agent.dispose();
  }
});
