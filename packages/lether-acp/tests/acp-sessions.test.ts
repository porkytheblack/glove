import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as acp from "@agentclientprotocol/sdk";
import { agentText, HangingModel, ScriptedModel, startRig, tempDir, tempProject, until } from "./acp-helpers.js";

/** The MCP fixture server of the lether package's own tests (read, not changed). */
const MCP_FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "../../lether/tests/fixtures/mcp/server.mjs");

test("cancel while a permission request is open: the request is withdrawn, the file is untouched, stop reason cancelled", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.txt" } },
      { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } },
      { say: "never reached" },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  let answer!: (response: acp.RequestPermissionResponse) => void;
  rig.setAnswer(() => new Promise((resolve) => { answer = resolve; }));
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const prompt = rig.prompt(session.sessionId, "Change two.");
    await until(() => rig.permissions.length === 1, 60_000, "the permission request");
    await rig.agent.notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId });
    // As the protocol requires of a client: answer open permission requests with cancelled.
    answer({ outcome: { outcome: "cancelled" } });
    const response = await prompt;
    assert.equal(response.stopReason, "cancelled");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\ntwo\n");
    const updates = rig.of(session.sessionId);
    const editId = (updates.find((update) => update.sessionUpdate === "tool_call" && update.kind === "edit") as { toolCallId: string }).toolCallId;
    const last = updates.filter((update) => update.sessionUpdate === "tool_call_update" && update.toolCallId === editId).at(-1);
    assert.equal(last?.sessionUpdate === "tool_call_update" ? last.status : undefined, "failed", "the call does not stay open");
  } finally {
    await rig.close();
  }
});

test("cancel while the model is working: the turn stops with cancelled", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new HangingModel({ root: [{ say: "after the cancel" }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const prompt = rig.prompt(session.sessionId, "Think hard.");
    await model.started;
    await rig.agent.notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId });
    assert.equal((await prompt).stopReason, "cancelled");
    assert.equal((await rig.prompt(session.sessionId, "Again.")).stopReason, "end_turn", "the session goes on after a cancel");
    assert.match(agentText(rig.of(session.sessionId)), /after the cancel/);
  } finally {
    await rig.close();
  }
});

test("two sessions on one connection run at once and stay apart", async () => {
  const first = tempProject({ "a.txt": "first\n" });
  const second = tempProject({ "b.txt": "second\n" });
  const model = new ScriptedModel({
    root: [
      (view) => (/a\.txt/.test(view.transcript) ? { call: "read", input: { path: "a.txt" } } : { call: "read", input: { path: "b.txt" } }),
      (view) => (/a\.txt/.test(view.transcript) ? { call: "read", input: { path: "a.txt" } } : { call: "read", input: { path: "b.txt" } }),
      (view) => ({ say: /first/.test(view.lastResult) ? "Read the first." : "Read the second." }),
      (view) => ({ say: /first/.test(view.lastResult) ? "Read the first." : "Read the second." }),
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const a = await rig.newSession(first);
    const b = await rig.newSession(second);
    assert.notEqual(a.sessionId, b.sessionId);
    const [ra, rb] = await Promise.all([rig.prompt(a.sessionId, "Read a.txt."), rig.prompt(b.sessionId, "Read b.txt.")]);
    assert.equal(ra.stopReason, "end_turn");
    assert.equal(rb.stopReason, "end_turn");
    assert.match(agentText(rig.of(a.sessionId)), /Read the first/);
    assert.match(agentText(rig.of(b.sessionId)), /Read the second/);
    const paths = (id: string) => rig.of(id).flatMap((update) => (update.sessionUpdate === "tool_call" ? (update.locations ?? []).map((location) => location.path) : []));
    assert.ok(paths(a.sessionId).every((path) => path.endsWith("a.txt")) && paths(a.sessionId).length === 1);
    assert.ok(paths(b.sessionId).every((path) => path.endsWith("b.txt")) && paths(b.sessionId).length === 1);
  } finally {
    await rig.close();
  }
});

test("session/load replays a saved session's conversation and plan; list and close", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  const home = tempDir("lether-acp-home-");
  const firstModel = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Read the notes", accept: [{ kind: "stated", statement: "read" }] }, { op: "start", id: "T1" }] } },
      { call: "read", input: { path: "notes.txt" } },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      { say: "The notes say one and two." },
    ],
  });
  const first = startRig({ model: firstModel, home });
  let id: string;
  try {
    await first.initialize();
    id = (await first.newSession(root)).sessionId;
    assert.equal((await first.prompt(id, "What do the notes say?")).stopReason, "end_turn");
    const listed = await first.agent.request(acp.methods.agent.session.list, { cwd: root });
    assert.ok(listed.sessions.some((session) => session.sessionId === id && session.title === "What do the notes say?"));
    await first.agent.request(acp.methods.agent.session.close, { sessionId: id });
    await first.agent.request(acp.methods.agent.session.close, { sessionId: id });
  } finally {
    await first.close();
  }

  const second = startRig({ model: new ScriptedModel({ root: [{ say: "Still one and two." }] }), home });
  try {
    await second.initialize();
    const loaded = await second.agent.request(acp.methods.agent.session.load, { sessionId: id, cwd: root, mcpServers: [] });
    assert.equal(loaded.modes?.currentModeId, "default");
    const replay = second.of(id);
    const kinds = replay.map((update) => update.sessionUpdate);
    assert.equal(kinds[0], "available_commands_update");
    const user = replay.find((update) => update.sessionUpdate === "user_message_chunk");
    assert.equal(user?.sessionUpdate === "user_message_chunk" && user.content.type === "text" ? user.content.text : undefined, "What do the notes say?");
    assert.match(agentText(replay), /The notes say one and two/);
    const read = replay.find((update) => update.sessionUpdate === "tool_call" && update.kind === "read");
    assert.ok(read && read.sessionUpdate === "tool_call" && read.status === "completed" && read.locations?.[0]?.path.endsWith("notes.txt"));
    const plan = replay.filter((update) => update.sessionUpdate === "plan").at(-1);
    assert.deepEqual(plan?.sessionUpdate === "plan" ? plan.entries.map((entry) => [entry.content, entry.status]) : [], [["Read the notes", "completed"]]);
    // The loaded session continues, with its history.
    assert.equal((await second.prompt(id, "And now?")).stopReason, "end_turn");
    assert.match(agentText(second.of(id)), /Still one and two/);
    // A session id this project does not have, and one that is not an id at all.
    await assert.rejects(second.agent.request(acp.methods.agent.session.load, { sessionId: "s_zzzz_00000000", cwd: root, mcpServers: [] }));
    await assert.rejects(second.agent.request(acp.methods.agent.session.load, { sessionId: "../../etc", cwd: root, mcpServers: [] }), /Not a Lether session id/);
  } finally {
    await second.close();
  }
});

test("modes: set_mode switches the root thread's permissions at runtime; the config option stays in step", async () => {
  const root = tempProject({ "notes.txt": "one\n" });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.txt" } },
      { call: "edit", input: { path: "notes.txt", old: "one", new: "ONE" } },
      { say: "Edited without asking." },
      { call: "edit", input: { path: "notes.txt", old: "ONE", new: "uno" } },
      { say: "Plan mode refused the edit." },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    await rig.agent.request(acp.methods.agent.session.setMode, { sessionId: session.sessionId, modeId: "accept-edits" });
    assert.equal((await rig.prompt(session.sessionId, "Uppercase it.")).stopReason, "end_turn");
    assert.equal(rig.permissions.length, 0, "accept-edits edits without asking");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "ONE\n");
    const options = await rig.agent.request(acp.methods.agent.session.setConfigOption, { sessionId: session.sessionId, configId: "mode", value: "plan" });
    assert.equal(options.configOptions.find((option) => option.id === "mode")?.type === "select" ? (options.configOptions.find((option) => option.id === "mode") as { currentValue: string }).currentValue : undefined, "plan");
    assert.equal((await rig.prompt(session.sessionId, "Change it again.")).stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "ONE\n", "plan mode is read-only");
    const modes = rig.of(session.sessionId).flatMap((update) => (update.sessionUpdate === "current_mode_update" ? [update.currentModeId] : []));
    assert.deepEqual(modes, ["accept-edits", "plan"]);
    await assert.rejects(rig.agent.request(acp.methods.agent.session.setMode, { sessionId: session.sessionId, modeId: "yolo" }), /Unknown mode/);
  } finally {
    await rig.close();
  }
});

test("client MCP servers run as the user's, their prompts become slash commands, and SSE is refused", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "docs__whoami", input: {} },
      // Lether redacts token=… in results; "none" would mean the client's env did not reach the server.
      (view) => ({ say: `whoami said ${/token=(\S+?)"/.exec(view.lastResult)?.[1] ?? "nothing"}` }),
      (view) => ({ say: `The prompt was: ${/Review [a-z]+\./.exec(view.transcript)?.[0] ?? "missing"}` }),
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const server: acp.McpServer = { name: "docs", command: process.execPath, args: [MCP_FIXTURE], env: [{ name: "FIXTURE_TOKEN", value: "abc123" }] };
    const session = await rig.newSession(root, [server]);
    assert.equal((await rig.prompt(session.sessionId, "Who are you on the docs server?")).stopReason, "end_turn");
    assert.match(agentText(rig.of(session.sessionId)), /whoami said \[redacted\]/);
    const commands = rig.of(session.sessionId).flatMap((update) => (update.sessionUpdate === "available_commands_update" ? update.availableCommands : []));
    const review = commands.find((command) => /review/.test(command.name));
    assert.ok(review, `the MCP prompt is a command (${commands.map((command) => command.name).join(", ")})`);
    assert.equal(review!.input?.hint, "<topic>");
    assert.equal((await rig.prompt(session.sessionId, `/${review!.name} release`)).stopReason, "end_turn");
    assert.match(agentText(rig.of(session.sessionId)), /The prompt was: Review release\./);
    await assert.rejects(rig.newSession(root, [{ type: "sse", name: "old", url: "http://127.0.0.1:1/sse", headers: [] }]), /SSE/);
  } finally {
    await rig.close();
  }
});

test("an untrusted project: the user is told what was withheld, and /trust stores the decision and reloads", async () => {
  const root = tempProject({
    "a.txt": "a\n",
    ".lether/settings.json": JSON.stringify({ permissions: { allow: ["shell(echo *)"] } }),
  });
  const home = tempDir("lether-acp-home-");
  const rig = startRig({ model: new ScriptedModel({ root: [{ say: "first" }, { say: "second" }] }), home });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Hello.")).stopReason, "end_turn");
    const told = agentText(rig.of(session.sessionId));
    assert.match(told, /wants to run code or widen permissions/);
    assert.match(told, /shell\(echo \*\)/);
    assert.match(told, /Type \/trust/);
    const commands = rig.of(session.sessionId).flatMap((update) => (update.sessionUpdate === "available_commands_update" ? update.availableCommands.map((command) => command.name) : []));
    assert.ok(commands.includes("trust"));
    assert.equal((await rig.prompt(session.sessionId, "/trust")).stopReason, "end_turn");
    assert.match(agentText(rig.of(session.sessionId)), /The project is trusted now/);
    const stored = readFileSync(join(home, ".lether", "trust.json"), "utf8");
    assert.ok(stored.includes(JSON.stringify(root).slice(1, -1)) || stored.length > 10, "the decision is stored in the home");
    assert.equal((await rig.prompt(session.sessionId, "Again.")).stopReason, "end_turn");
    assert.match(agentText(rig.of(session.sessionId)), /second/);
  } finally {
    await rig.close();
  }
});

test("prompt content: embedded resources become context, links are named, images are refused with a note", async () => {
  const root = tempProject({ "src/a.ts": "export const a = 1;\n" });
  const model = new ScriptedModel({ root: [(view) => ({ say: /unsaved buffer text/.test(view.transcript) && /- src\/a\.ts/.test(view.transcript) && /outside the project/.test(view.transcript) ? "saw it all" : "missing context" })] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const response = await rig.prompt(session.sessionId, [
      { type: "text", text: "Look at these." },
      { type: "resource_link", name: "a.ts", uri: `file://${join(root, "src/a.ts")}` },
      { type: "resource_link", name: "passwd", uri: "file:///etc/passwd" },
      { type: "resource", resource: { uri: `file://${join(root, "src/b.ts")}`, text: "unsaved buffer text" } },
      { type: "image", data: "aGk=", mimeType: "image/png" },
    ]);
    assert.equal(response.stopReason, "end_turn");
    const text = agentText(rig.of(session.sessionId));
    assert.match(text, /saw it all/);
    assert.match(text, /Not passed to the agent: an image/);
  } finally {
    await rig.close();
  }
});

test("session/new refuses a relative or missing cwd, and works only after initialize", async () => {
  const rig = startRig({ model: new ScriptedModel({ root: [] }), home: tempDir("lether-acp-home-") });
  try {
    await assert.rejects(rig.newSession(tempProject({ "a.txt": "a" })), /initialized/);
    await rig.initialize();
    await assert.rejects(rig.newSession("relative/path"), /absolute/);
    await assert.rejects(rig.newSession("/definitely/not/here"), /not a directory/);
    await assert.rejects(rig.prompt("s_nope_00000000", "hi"), /Resource not found/);
  } finally {
    await rig.close();
  }
});

test("no model configured: session/new fails with auth required and says how to set one", async () => {
  const rig = startRig({ model: undefined, home: tempDir("lether-acp-home-"), env: {} });
  try {
    await rig.initialize();
    await assert.rejects(rig.newSession(tempProject({ "a.txt": "a" })), (error: unknown) => {
      const failure = error as { code?: number; message?: string };
      return failure.code === -32000 && /LETHER_MODEL/.test(failure.message ?? "");
    });
  } finally {
    await rig.close();
  }
});
