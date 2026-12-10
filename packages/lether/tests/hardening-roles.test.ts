import assert from "node:assert/strict";
import test from "node:test";
import { assemble } from "../src/index.js";
import { createLether } from "../src/lether.js";
import { tempDir, writeFiles } from "./assemble-helpers.js";
import { Metered } from "./core-helpers.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

test("compaction runs on the compact role's model, and the thread goes back to its own model after", async () => {
  const lead = new ScriptedModel({ root: [{ call: "glob", input: { pattern: "*" } }, { say: "done" }] }, "lead");
  const summariser = new ScriptedModel({
    root: [(view) => {
      assert.match(view.transcript, /Summarise the work so far/);
      return { say: "Summary of the work." };
    }],
  }, "summariser");
  const agent = createLether({
    root: tempProject({ "a.txt": "a\n" }), stateDir: tempState(),
    model: new Metered(lead, (call) => (call === 1 ? 150_000 : 10)),
    models: { summariser },
    roleModels: { compact: "summariser" },
  });
  try {
    const result = await agent.run("Go.");
    assert.equal(result.text, "done");
    assert.equal(summariser.requests.length, 1, "the compaction request went to the compact model");
    assert.equal(lead.requests.length, 2, "the lead saw only its own turns");
    assert.doesNotMatch(lead.requests[1]!.transcript.split("---").at(-1)!, /Summarise the work so far/);
  } finally {
    await agent.dispose();
  }
});

test("a thread in plan mode runs on the plan role's model; one started on a named model keeps it", async () => {
  const lead = new ScriptedModel({ th_2: [{ say: "named model answer" }] }, "lead");
  const planner = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "self", model: "lead-by-name", goal: "Say hello." }] } },
      { say: "planned" },
    ],
  }, "planner");
  const agent = createLether({
    root: tempProject({ "a.txt": "a\n" }), stateDir: tempState(), mode: "plan",
    model: lead,
    models: { planner, "lead-by-name": lead },
    roleModels: { plan: "planner" },
  });
  try {
    const result = await agent.run("Plan it.");
    assert.equal(result.text, "planned");
    assert.equal(planner.seenBy("root").length, 2);
    assert.equal(lead.seenBy("root").length, 0, "the lead model saw nothing of the plan-mode thread");
    assert.equal(lead.seenBy("th_2").length, 1, "a child started on a model by name keeps it in plan mode");
    assert.equal(planner.seenBy("th_2").length, 0);
  } finally {
    await agent.dispose();
  }
});

test("models.plan in the settings reaches plan-mode threads through assemble", async () => {
  const root = writeFiles(tempDir("roles"), {
    "a.txt": "a\n",
    ".lether/settings.json": JSON.stringify({ mode: "plan", models: { plan: "planner", compact: "planner" } }),
  });
  const home = tempDir("home");
  const lead = new ScriptedModel({}, "lead");
  const planner = new ScriptedModel({ root: [{ say: "planned" }] }, "planner");
  const assembled = await assemble({
    root, home, model: lead, watch: false, persist: false, onTrust: async () => true,
    resolveModel: (name) => (name === "planner" ? planner : undefined),
  });
  try {
    const result = await assembled.lether.run("Plan it.");
    assert.equal(result.text, "planned");
    assert.equal(lead.requests.length, 0);
  } finally {
    await assembled.dispose();
  }
});
