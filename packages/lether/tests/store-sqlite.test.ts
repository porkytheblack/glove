import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Message } from "glove-core";
import {
  LetherDatabase, LetherStore, SessionLockedError, gitCommonDir, listSessions, openSession, projectDir, projectId, titleFrom, unansweredCalls,
} from "../src/store/index.js";
import { BUGGY_PROJECT, tempProject } from "./helpers.js";
import { FIXTURE, runScript, tempHome } from "./store-helpers.js";

/** Every shape of message Glove core and Lether write to a store. */
const SHAPES: Message[] = [
  { sender: "user", text: "Fix sum. ünïcödé — \u0000 and \"quotes\"\n<tags>", id: "u1", pre_modified_text: "fix sum" },
  { sender: "user", text: "Look at this", content: [
    { type: "text", text: "Look at this" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
    { type: "document", name: "spec.pdf", source: { type: "url", media_type: "application/pdf", url: "https://example.invalid/spec.pdf" } },
  ] },
  { sender: "user", text: "<location>…</location>", framework_context: "runtime", context_key: "lether" },
  { sender: "agent", text: "", reasoning_content: "I should read it.", tool_calls: [
    { tool_name: "read", input_args: { path: "src/sum.js", range: [1, 3] }, id: "toolu_1" },
    { tool_name: "shell", input_args: { command: "node --test" }, id: "toolu_2", provider_options: { anthropic: { cache: true } } },
  ], provider_options: { openai: { response_id: "resp_1" } } },
  { sender: "user", text: "tool results", tool_results: [
    { tool_name: "read", call_id: "toolu_1", result: { status: "success", data: "1  export function sum", renderData: { lines: 3 }, summary: "read 3 lines" }, duration_ms: 12 },
    { tool_name: "shell", call_id: "toolu_2", result: { status: "error", data: null, message: "exit 1" }, duration_ms: 340 },
  ] },
  { sender: "agent", text: "", tool_calls: [{ tool_name: "deploy", input_args: {}, id: "toolu_3" }] },
  { sender: "user", text: "tool results", tool_results: [{ tool_name: "deploy", call_id: "toolu_3", result: { status: "success", data: "queued" }, deferred: true }] },
  { sender: "user", text: "deferred results", framework_context: "deferred_tools", deferred_tool_results: [
    { tool_name: "deploy", call_id: "toolu_3", result: { status: "aborted", data: null, message: "abandoned" } },
  ] },
  { sender: "user", text: "<thread-messages>…</thread-messages>", framework_context: "event" },
  { sender: "user", text: "[inbox]", framework_context: "inbox" },
  { sender: "user", text: "Skill body", is_skill_injection: true },
  { sender: "user", text: "Summarise.", is_compaction_request: true },
  { sender: "user", text: "[Conversation summary from compaction]\n\n…", is_compaction: true },
  { sender: "agent", text: "Done." },
];

test("store: every message shape round-trips through SQLite exactly, with counters and permissions", async () => {
  const file = join(tempHome(), "db", "sessions.db");
  const first = new LetherDatabase(file);
  const store = new LetherStore(first, { session: "s1", thread: "th_1" });
  await store.appendMessages(SHAPES.slice(0, 5));
  await store.appendMessages(SHAPES.slice(5));
  await store.addTokens({ tokens_in: 1000, tokens_out: 50, cache_read_input_tokens: 9000 });
  await store.incrementTurn();
  await store.setPermission("deploy", "granted", { env: "staging" });
  await store.setPermission("shell", "denied");
  const other = new LetherStore(first, { session: "s1", thread: "th_2" });
  await other.appendMessages([{ sender: "user", text: "child" }]);
  first.close();

  const second = new LetherDatabase(file);
  const again = new LetherStore(second, { session: "s1", thread: "th_1" });
  assert.deepStrictEqual(await again.getMessages(), JSON.parse(JSON.stringify(SHAPES)));
  assert.deepStrictEqual(await again.getMessages(), SHAPES, "no field is lost or added");
  assert.deepEqual(await again.getTokenConsumption(), { tokens_in: 1000, tokens_out: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 9000 });
  assert.equal(await again.getTurnCount(), 1);
  assert.equal(await again.getTokenCount(), await store.getTokenCount(), "pressure is the same after a restart");
  assert.equal(await again.getPermission("deploy", { env: "staging" }), "granted");
  assert.equal(await again.getPermission("deploy", { env: "prod" }), "unset");
  assert.equal(await again.getPermission("shell"), "denied");
  assert.deepEqual(await new LetherStore(second, { session: "s1", thread: "th_2" }).getMessages(), [{ sender: "user", text: "child" }]);
  assert.deepEqual(await new LetherStore(second, { session: "s2", thread: "th_1" }).getMessages(), []);
  // Glove's task and inbox tools are only added for stores that keep tasks or an inbox.
  const shaped = again as unknown as Record<string, unknown>;
  for (const method of ["getTasks", "addTasks", "updateTask", "getInboxItems", "addInboxItem", "updateInboxItem"]) assert.equal(shaped[method], undefined, method);

  await again.appendMessages([{ sender: "user", text: "more" }]);
  assert.equal((await again.getMessages()).length, SHAPES.length + 1, "appends continue after the saved ones");
  second.close();
});

test("store: the database is in WAL mode under the project directory", () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const dir = projectDir({ root, home });
  assert.equal(dir, join(home, ".lether", "projects", projectId(root)));
  const db = new LetherDatabase(join(dir, "sessions.db"));
  assert.equal((db.statement("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  db.close();
});

test("store: worktrees of one repository share a project id; a plain directory is keyed by its path", () => {
  const root = tempProject(BUGGY_PROJECT);
  const worktree = join(mkdtempSync(join(tmpdir(), "lether-wt-")), "wt");
  execFileSync("git", ["worktree", "add", "--quiet", "-b", "side", worktree], { cwd: root, stdio: "pipe" });
  assert.equal(gitCommonDir(worktree), realpathSync(join(root, ".git")));
  assert.equal(projectId(worktree), projectId(root));
  assert.equal(projectId(join(root, "src")), projectId(root), "a subdirectory belongs to its repository");
  const plain = tempProject({ "a.txt": "a" }, { git: false });
  const another = tempProject({ "a.txt": "a" }, { git: false });
  assert.equal(gitCommonDir(plain), undefined);
  assert.notEqual(projectId(plain), projectId(another));
  assert.match(projectId(plain), /^[0-9a-f]{16}$/);
});

test("store: a session cannot be opened twice in one process; the lock is free again after close", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const first = await openSession({ root, home });
  await assert.rejects(openSession({ root, home, session: first.sessionId }), (error: unknown) => {
    assert.ok(error instanceof SessionLockedError);
    assert.match(error.message, new RegExp(`Session ${first.sessionId} is already open in this process`));
    return true;
  });
  first.close();
  const second = await openSession({ root, home, session: first.sessionId });
  assert.equal(second.sessionId, first.sessionId);
  second.close();
  await assert.rejects(openSession({ root, home, session: "s_nope" }), /There is no session s_nope/);
});

test("store: a live process's lock is refused with its pid; a dead one's is taken over", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const opened = await openSession({ root, home });
  const id = opened.sessionId;
  opened.close();

  let holder: number | undefined;
  let refusal: unknown;
  const run = runScript(FIXTURE, ["hold", root, home, id], {
    onLine: (line, child) => {
      if (line !== "held") return;
      holder = child.pid;
      openSession({ root, home, session: id })
        .then((session) => { session.close(); refusal = new Error("opened a held session"); })
        .catch((error: unknown) => { refusal = error; })
        .finally(() => child.kill("SIGKILL"));
    },
  });
  const exited = await run;
  assert.equal(exited.signal, "SIGKILL", exited.stderr);
  assert.ok(refusal instanceof SessionLockedError, String(refusal));
  assert.equal(refusal.pid, holder);
  assert.match(refusal.message, new RegExp(`already open by process ${holder} `));

  const taken = await openSession({ root, home, session: id });
  assert.equal(taken.extension.sessionId, id);
  const lock = taken.database.lockHolder(id)!;
  assert.equal(lock.pid, process.pid, "the dead holder's lock now belongs to this process");
  taken.close();
  assert.equal(taken.database.isOpen, false);
});

test("store: listing sessions, and what a dangling tool call looks like", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  assert.deepEqual(listSessions({ root, home }), [], "no database yet: nothing, and nothing is created");
  assert.equal(existsSync(projectDir({ root, home })), false);
  assert.equal(titleFrom("Fix   the\nsum function.\n\n<hook-context>\nsecret\n</hook-context>"), "Fix the sum function.");
  assert.equal(titleFrom("x".repeat(200)).length, 80);
  assert.deepEqual(unansweredCalls(SHAPES), []);
  const calls = [{ tool_name: "read", input_args: {}, id: "a" }, { tool_name: "grep", input_args: {}, id: "b" }];
  assert.deepEqual(unansweredCalls([{ sender: "agent", text: "", tool_calls: calls }]).map((call) => call.id), ["a", "b"]);
  assert.deepEqual(unansweredCalls([
    { sender: "agent", text: "", tool_calls: calls },
    { sender: "user", text: "tool results", tool_results: [{ tool_name: "read", call_id: "a", result: { status: "success", data: "" } }] },
  ]).map((call) => call.id), ["b"]);
});
