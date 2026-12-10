import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HookBus } from "../src/index.js";
import { reduceAll } from "../src/events/index.js";
import { ScriptedModel } from "./helpers.js";
import { ofType, rig, until } from "./events-helpers.js";

test("events: a hook's denial, a policy's denial and a changed directory are reported", async (t) => {
  const hooks = new HookBus();
  hooks.on("PreToolUse", () => ({ decision: "deny", reason: "No greps on Fridays." }), { matcher: "grep" });
  const model = new ScriptedModel({
    root: [
      { call: "grep", input: { pattern: "sum" } },
      { call: "shell", input: { command: "rm -rf build" } },
      { call: "shell", input: { command: "cd src" } },
      { say: "done" },
    ],
  });
  const { agent, seen } = rig(model, { headless: true, lether: { hooks, mode: "default", rules: { allow: ["shell(cd src)"], deny: ["shell(rm *)"] } } });
  t.after(() => agent.dispose());
  await agent.run("Try things.");
  const blocked = ofType(seen, "hook.blocked");
  assert.deepEqual(blocked.map((event) => `${event.hook}:${event.tool}:${event.reason}`), ["PreToolUse:grep:No greps on Fridays."]);
  const decisions = ofType(seen, "tool.decision").map((event) => `${event.tool}:${event.decision}:${event.by}${event.rule ? `:${event.rule}` : ""}`);
  assert.deepEqual(decisions, ["grep:deny:hook", "shell:deny:policy:shell(rm *)", "shell:allow:policy"]);
  const location = ofType(seen, "location.changed")[0]!;
  assert.equal(location.thread, agent.root.id);
  assert.equal(location.cwd, "src");
  const view = reduceAll(seen);
  assert.deepEqual(view.location, { thread: agent.root.id, cwd: "src" });
  const statuses = view.threads[agent.root.id]!.transcript.flatMap((entry) => (entry.kind === "tool" ? [`${entry.tool}:${entry.status}`] : []));
  assert.deepEqual(statuses, ["grep:denied", "shell:denied", "shell:done"]);
});

test("events: files changed outside Lether are reported as external.change", async (t) => {
  const model = new ScriptedModel({ root: [{ say: "nothing to do" }] });
  const { agent, seen, root } = rig(model, { events: { external: true, externalDebounceMs: 50 } });
  t.after(() => agent.dispose());
  await agent.run("Wait.");
  // The watcher starts asynchronously; keep touching the file until a change is reported.
  let n = 0;
  await until(() => {
    writeFileSync(join(root, "notes.md"), `edited outside ${++n}\n`);
    return ofType(seen, "external.change").length > 0;
  }, 20_000, "an external change");
  const change = ofType(seen, "external.change")[0]!;
  assert.equal(change.kind, "files");
  assert.ok(change.paths.includes("notes.md"));
});

test("events: a turn that fails with a model error is reported as turn.failed and the view leaves it idle", async (t) => {
  const model = new ScriptedModel({ root: [() => { throw new Error("the provider is down"); }] });
  const { agent, seen } = rig(model);
  t.after(() => agent.dispose());
  await assert.rejects(agent.run("Do something."), /the provider is down/);
  const failed = ofType(seen, "turn.failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0]!.thread, agent.root.id);
  assert.equal(failed[0]!.aborted, false);
  assert.match(failed[0]!.error, /the provider is down/);
  assert.equal(ofType(seen, "turn.finished").length, 0);
  const view = reduceAll(seen);
  assert.equal(view.threads[agent.root.id]!.turn, "idle");
  assert.equal(view.status, "idle");
});
