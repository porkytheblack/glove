import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openSurface, reduceAll } from "../src/index.js";
import { ScriptedModel, tempProject } from "./helpers.js";

test("openSurface: events, an approval answered through the broker, and one close", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const home = mkdtempSync(join(tmpdir(), "lether-test-home-"));
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Changed a.txt." },
    ],
  });
  const surface = await openSurface({ root, home, model, persist: false, watch: false, semantic: false, trust: "trusted" });
  try {
    const asked: string[] = [];
    surface.interactions.onRequest((request) => {
      asked.push(request.kind);
      surface.interactions.respond(request.id, { decision: "allow" });
    });
    const result = await surface.lether.run("Change one to two in a.txt.");
    assert.match(result.text, /Changed a\.txt/);
    assert.deepEqual(asked, ["approval"], "the edit waited for the surface's answer");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    const types = new Set(surface.events.history().map((event) => event.type));
    for (const type of ["session.started", "turn.started", "tool.finished", "approval.resolved", "turn.finished"]) assert.ok(types.has(type as never), `saw ${type}`);
    assert.equal(reduceAll(surface.events.history()).status, "idle");
  } finally {
    await surface.close();
    await surface.close();
  }
  assert.equal(surface.events.history().at(-1)?.type, "session.disposed");
});
