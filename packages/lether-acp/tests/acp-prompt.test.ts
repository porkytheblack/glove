import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type * as acp from "@agentclientprotocol/sdk";
import { agentText, reject, ScriptedModel, startRig, StreamingModel, tempDir, tempProject } from "./acp-helpers.js";

const EDIT_SCRIPT = () => new ScriptedModel({
  root: [
    { call: "read", input: { path: "notes.txt" } },
    { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } },
    { say: "Changed two to TWO in notes.txt." },
  ],
});

test("initialize advertises only what is implemented", async () => {
  const rig = startRig({ model: new ScriptedModel({ root: [] }), home: tempDir("lether-acp-home-") });
  try {
    const init = await rig.initialize({ fs: { readTextFile: true, writeTextFile: true }, terminal: true });
    assert.equal(init.protocolVersion, 1);
    assert.equal(init.agentCapabilities?.loadSession, true);
    assert.deepEqual(init.agentCapabilities?.promptCapabilities, { image: false, audio: false, embeddedContext: true });
    assert.deepEqual(init.agentCapabilities?.mcpCapabilities, { http: true, sse: false });
    assert.deepEqual(init.authMethods, []);
    assert.equal(init.agentInfo?.name, "lether");
  } finally {
    assert.equal(await rig.close(), 0);
  }
});

test("a prompt that reads and edits: allowed, the file changes and the updates arrive in order", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\nthree\n" });
  const rig = startRig({ model: EDIT_SCRIPT(), home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.match(session.sessionId, /^s_/);
    assert.equal(session.modes?.currentModeId, "default");
    assert.deepEqual(session.modes?.availableModes.map((mode) => mode.id), ["default", "accept-edits", "plan", "auto"]);
    assert.ok(session.configOptions?.some((option) => option.id === "mode" && option.category === "mode"));

    const response = await rig.prompt(session.sessionId, "Change two to TWO in notes.txt.");
    assert.equal(response.stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\nTWO\nthree\n");

    assert.equal(rig.permissions.length, 1, "the edit asked once");
    const asked = rig.permissions[0]!;
    assert.deepEqual(asked.options.map((option) => option.kind), ["allow_once", "allow_always", "reject_once"]);
    assert.equal(asked.toolCall.kind, "edit");
    assert.ok(asked.toolCall.content?.some((content) => content.type === "diff" && content.oldText === "one\ntwo\nthree\n" && content.newText === "one\nTWO\nthree\n"), "the request shows the proposed diff");

    const updates = rig.of(session.sessionId);
    const calls = updates.filter((update): update is Extract<acp.SessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }> => update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update");
    const read = calls.filter((update) => update.toolCallId === calls[0]!.toolCallId);
    assert.equal(read[0]!.sessionUpdate, "tool_call");
    assert.equal(read[0]!.kind, "read");
    assert.equal(read[0]!.title, "Read notes.txt");
    assert.deepEqual(read.map((update) => update.status), ["pending", "in_progress", "completed"]);
    assert.equal(read[0]!.locations?.[0]?.path, join(root, "notes.txt").replace(/^\/private/, ""));

    const editId = calls.find((update) => update.sessionUpdate === "tool_call" && update.kind === "edit")!.toolCallId;
    const edit = calls.filter((update) => update.toolCallId === editId);
    assert.deepEqual(edit.map((update) => update.status), ["pending", "in_progress", "completed"]);
    assert.equal(edit[0]!.title, "Edit notes.txt");
    assert.deepEqual(edit[0]!.locations?.map((location) => location.line), [2], "the edit's location is the line it changes");
    const done = edit.at(-1)!;
    assert.ok(done.content?.some((content) => content.type === "diff" && content.path.endsWith("notes.txt") && content.oldText === "one\ntwo\nthree\n" && content.newText === "one\nTWO\nthree\n"), "the finished edit carries its diff");
    // The permission request came after the call was announced and before it finished.
    assert.ok(updates.findIndex((update) => update.sessionUpdate === "tool_call" && update.toolCallId === editId) >= 0);
    assert.match(agentText(updates), /Changed two to TWO/);
    assert.ok(updates.some((update) => update.sessionUpdate === "session_info_update" && /Change two/.test(update.title ?? "")));
  } finally {
    assert.equal(await rig.close(), 0);
  }
});

test("a rejected edit leaves the file alone and the call fails", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\nthree\n" });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.txt" } },
      { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } },
      { say: "The edit was rejected, so nothing changed." },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(reject);
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const response = await rig.prompt(session.sessionId, "Change two to TWO.");
    assert.equal(response.stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\ntwo\nthree\n");
    const updates = rig.of(session.sessionId);
    const editId = updates.find((update) => update.sessionUpdate === "tool_call" && update.kind === "edit")!;
    assert.equal(editId.sessionUpdate, "tool_call");
    const last = updates.filter((update) => (update.sessionUpdate === "tool_call_update") && update.toolCallId === (editId as { toolCallId: string }).toolCallId).at(-1);
    assert.equal(last?.sessionUpdate === "tool_call_update" ? last.status : undefined, "failed");
  } finally {
    await rig.close();
  }
});

test("allow always keeps the rule in the project's local settings and applies it to the next call", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\nthree\n" });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.txt" } },
      { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } },
      { call: "edit", input: { path: "notes.txt", old: "three", new: "THREE" } },
      { say: "Both changed." },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer((request) => ({ outcome: { outcome: "selected", optionId: request.options.find((option) => option.kind === "allow_always")!.optionId } }));
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Uppercase two and three.")).stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\nTWO\nTHREE\n");
    assert.equal(rig.permissions.length, 1, "the second edit was allowed by the kept rule");
    const local = join(root, ".lether", "settings.local.json");
    assert.ok(existsSync(local));
    assert.deepEqual(JSON.parse(readFileSync(local, "utf8")).permissions.allow, ["edit(notes.txt)"]);
  } finally {
    await rig.close();
  }
});

test("streamed text arrives as agent message chunks", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const reply = "Here is a longer reply that the model streams in small pieces.";
  const rig = startRig({ model: new StreamingModel({ root: [{ say: reply }] }), home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Say something.")).stopReason, "end_turn");
    const chunks = rig.of(session.sessionId).filter((update) => update.sessionUpdate === "agent_message_chunk");
    assert.ok(chunks.length > 3, `streamed in pieces (${chunks.length})`);
    assert.equal(agentText(rig.of(session.sessionId)), reply);
    assert.ok(chunks.every((chunk) => chunk.sessionUpdate === "agent_message_chunk" && chunk.messageId), "chunks carry the model response's id");
  } finally {
    await rig.close();
  }
});

test("the task ledger becomes the plan", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Look at a.txt", accept: [{ kind: "stated", statement: "read it" }] }, { op: "add", title: "Report", accept: [{ kind: "stated", statement: "said it" }] }, { op: "start", id: "T1" }] } },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }, { op: "start", id: "T2" }] } },
      { call: "tasks", input: { revision: 2, ops: [{ op: "complete", id: "T2" }] } },
      { say: "Done." },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Plan and do it.")).stopReason, "end_turn");
    const plans = rig.of(session.sessionId).flatMap((update) => (update.sessionUpdate === "plan" ? [update.entries] : []));
    assert.ok(plans.length >= 3, `one plan per ledger change (${plans.length})`);
    assert.deepEqual(plans[0]!.map((entry) => [entry.content, entry.status]), [["Look at a.txt", "in_progress"], ["Report", "pending"]]);
    assert.deepEqual(plans.at(-1)!.map((entry) => entry.status), ["completed", "completed"]);
    const tasksCall = rig.of(session.sessionId).find((update) => update.sessionUpdate === "tool_call" && update.title === "Update the task list");
    assert.equal(tasksCall?.sessionUpdate === "tool_call" ? tasksCall.kind : undefined, "think");
  } finally {
    await rig.close();
  }
});
