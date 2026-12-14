import assert from "node:assert/strict";
import test from "node:test";
import { initialView, reduceAll, type LetherEvent, type TranscriptEntry } from "lether";
import { complete, completions, parseSlash } from "../src/tui/commands.js";
import {
  backspace, down, editorOf, emptyEditor, historyDown, historyUp, insert, killWord, layout, left, remember, up,
} from "../src/tui/editor.js";
import {
  argSummary, cacheShare, diffSummary, fitSegments, formatDuration, formatElapsed, formatTokens, headLines, shortPath, tailLines, truncate, width,
} from "../src/tui/format.js";
import { advance, costReport, isVisible, taskRows, threadRows, toolParts, turnHeadline, turnSummary } from "../src/tui/model.js";
import { colorFromEnv } from "../src/tui/theme.js";

test("width and truncate count terminal columns, wide characters as two", () => {
  assert.equal(width("abc"), 3);
  assert.equal(width("日本"), 4);
  assert.equal(truncate("hello world", 8), "hello w…");
  assert.equal(truncate("hello", 5), "hello");
  assert.equal(truncate("日本語テキスト", 5), "日本…");
  assert.ok(width(truncate("日本語テキスト", 5)) <= 5);
  assert.equal(truncate("abc", 0), "");
  assert.equal(truncate("abc", 1), "…");
});

test("fitSegments drops the least important parts first, then truncates", () => {
  const segments = [{ text: "/home/me/project", priority: 1 }, { text: "mode default", priority: 2 }, { text: "openrouter/some/model", priority: 4 }];
  assert.equal(fitSegments(segments, 100), "/home/me/project · mode default · openrouter/some/model");
  assert.equal(fitSegments(segments, 35), "/home/me/project · mode default");
  assert.equal(fitSegments(segments, 10), "/home/me/…");
  assert.equal(shortPath("/home/me/project/src/tui", 12), "…ect/src/tui", "keeps the end, as much as fits");
  assert.equal(shortPath("/short", 12), "/short");
  assert.ok(width(shortPath("/a/very/long/path/to/somewhere", 12)) <= 12);
});

test("durations, tokens and the cache share", () => {
  assert.equal(formatDuration(250), "250ms");
  assert.equal(formatDuration(2500), "2.5s");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(187_000), "3m07s");
  assert.equal(formatElapsed(999), "0s");
  assert.equal(formatElapsed(5400), "5s");
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1234), "1.2k");
  assert.equal(formatTokens(56_789), "57k");
  assert.equal(formatTokens(2_500_000), "2.5M");
  assert.equal(cacheShare({ tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreation: 0 }), undefined);
  // OpenAI-style: cached tokens are part of tokensIn.
  assert.equal(cacheShare({ tokensIn: 1000, tokensOut: 0, cacheRead: 250, cacheCreation: 0 }), 0.25);
  // Anthropic-style: tokensIn excludes them.
  assert.equal(cacheShare({ tokensIn: 100, tokensOut: 0, cacheRead: 900, cacheCreation: 0 }), 0.9);
});

test("head and tail lines report what they left out", () => {
  assert.deepEqual(headLines("a\nb\nc\n", 2), { lines: ["a", "b"], hidden: 1 });
  assert.deepEqual(headLines("", 2), { lines: [], hidden: 0 });
  assert.deepEqual(tailLines("a\nb\nc", 2), { lines: ["b", "c"], hidden: 1 });
});

test("argument summaries pick what a person wants to see", () => {
  assert.equal(argSummary("read", JSON.stringify({ path: "src/a.ts" })), "src/a.ts");
  assert.equal(argSummary("shell", JSON.stringify({ command: "npm test\n  -- --watch=false" })), "npm test -- --watch=false");
  assert.equal(argSummary("edit", JSON.stringify({ edits: [{ path: "a.ts", old: "x", new: "y" }, { path: "b.ts", old: "x", new: "y" }] })), "a.ts, b.ts (2 edits)");
  assert.equal(argSummary("grep", JSON.stringify({ pattern: "TODO", path: "src" })), "TODO in src");
  assert.equal(argSummary("agent", JSON.stringify({ runs: [{ goal: "Look around", agent: "explore" }] })), "explore: Look around");
  assert.equal(argSummary("tasks", JSON.stringify({ revision: 0, ops: [{ op: "start", id: "T1" }] })), "start T1");
  assert.equal(argSummary("mcp_tool", JSON.stringify({ query: "weather" })), "weather");
  assert.equal(argSummary("other", "not json…"), "not json…");
});

test("diff summaries of edits and writes are bounded", () => {
  assert.deepEqual(diffSummary("edit", JSON.stringify({ path: "a", old: "one", new: "two" })), { lines: ["- one", "+ two"], hidden: 0 });
  const long = diffSummary("write", JSON.stringify({ path: "a", content: "1\n2\n3\n4\n5\n" }), 3);
  assert.deepEqual(long, { lines: ["+ 1", "+ 2", "+ 3"], hidden: 2 });
  assert.deepEqual(diffSummary("shell", JSON.stringify({ command: "ls" })), { lines: [], hidden: 0 });
});

test("the editor: insert, newline, backspace over surrogate pairs, line moves", () => {
  let state = insert(emptyEditor, "ab");
  state = insert(state, "\r\ncd");
  assert.equal(state.text, "ab\ncd");
  assert.deepEqual(layout(state), { lines: ["ab", "cd"], row: 1, column: 2 });
  const upped = up(state)!;
  assert.equal(upped.cursor, 2);
  assert.equal(up(upped), undefined, "the first line hands over to history");
  assert.equal(down(upped)!.cursor, 5);
  assert.equal(down(state), undefined);
  const emoji = insert(emptyEditor, "a😀");
  assert.equal(backspace(emoji).text, "a");
  assert.equal(left(emoji).cursor, 1);
  assert.equal(killWord(editorOf("run the tests")).text, "run the ");
});

test("history walks back and returns to the draft", () => {
  let history = remember(remember({ items: [] }, "one"), "two");
  history = remember(history, "two");
  assert.deepEqual(history.items, ["one", "two"], "a repeat is kept once");
  const first = historyUp(history, "draft")!;
  assert.equal(first.text, "two");
  const second = historyUp(first.history, first.text)!;
  assert.equal(second.text, "one");
  assert.equal(historyUp(second.history, second.text), undefined);
  const back = historyDown(second.history)!;
  assert.equal(back.text, "two");
  assert.equal(historyDown(back.history)!.text, "draft");
});

test("slash commands: parsing, completion and paths that are not commands", () => {
  assert.deepEqual(parseSlash("/mode auto"), { name: "mode", args: "auto" });
  assert.deepEqual(parseSlash("  /help  "), { name: "help", args: "" });
  assert.equal(parseSlash("/etc/hosts is wrong"), undefined);
  assert.equal(parseSlash("hello"), undefined);
  const hints = [{ name: "deploy", description: "Ship it", source: "project" }, { name: "debug-tests", description: "x", source: "user" }];
  assert.deepEqual(completions("/de", hints).map((hint) => hint.name), ["deploy", "debug-tests"]);
  assert.equal(complete("/de", hints), undefined, "no longer common prefix than typed");
  assert.equal(complete("/dep", hints), "/deploy ");
  assert.equal(complete("/he", hints), "/help ");
  assert.deepEqual(completions("/help me", hints), [], "no hints once arguments start");
});

test("NO_COLOR switches colour off only when set and not empty", () => {
  assert.equal(colorFromEnv({}), true);
  assert.equal(colorFromEnv({ NO_COLOR: "" }), true);
  assert.equal(colorFromEnv({ NO_COLOR: "1" }), false);
});

let seq = 0;
const ev = <T extends LetherEvent["type"]>(type: T, body: Omit<Extract<LetherEvent, { type: T }>, "v" | "seq" | "at" | "session" | "type">): LetherEvent =>
  ({ v: 1, seq: ++seq, at: "2026-01-01T00:00:00.000Z", session: "s1", type, ...body }) as unknown as LetherEvent;

test("advance prints settled entries in order and holds back from the first that may change", () => {
  seq = 0;
  const events = [
    ev("session.started", { root: "/p", mode: "default", rootThread: "th_1", restored: false }),
    ev("turn.started", { thread: "th_1", source: "user", request: "go" }),
    ev("tool.requested", { thread: "th_1", call: "c1", tool: "read", input: "{\"path\":\"a\"}" }),
    ev("tool.requested", { thread: "th_1", call: "c2", tool: "read", input: "{\"path\":\"b\"}" }),
    ev("tool.finished", { thread: "th_1", call: "c2", tool: "read", ok: true, status: "success", summary: "read b", preview: "x" }),
  ];
  const view = reduceAll(events, initialView());
  const transcript = view.threads.th_1!.transcript;
  const first = advance(transcript, 0);
  assert.deepEqual(first.ready.map((entry) => entry.kind), ["user"], "c1 still runs, so c2 waits behind it");
  assert.equal(first.pending.length, 2);
  const flushed = advance(transcript, first.last, true);
  assert.equal(flushed.ready.length, 2);
  assert.equal(advance(transcript, flushed.last).ready.length, 0);
});

test("tool parts: status words, denial reasons and no repeated summaries", () => {
  const base = { kind: "tool" as const, call: "c", tool: "read", input: "{\"path\":\"a.ts\"}", seq: 1 };
  assert.deepEqual(toolParts({ ...base, status: "done", summary: "read a.ts:1-4", durationMs: 12 }), { tool: "read", args: "a.ts", status: "ok", detail: "a.ts:1-4", duration: "12ms" });
  assert.equal(toolParts({ ...base, status: "done", summary: "read a.ts" }).detail, undefined);
  assert.equal(toolParts({ ...base, status: "denied", reason: "not now" }).detail, "not now");
  assert.equal(toolParts({ ...base, status: "waiting", reason: "Edits ask" }).status, "waiting for approval");
  const hidden: TranscriptEntry = { kind: "assistant", request: "r", text: " ", streaming: false, truncated: false, seq: 2 };
  assert.equal(isVisible(hidden), false);
  assert.equal(isVisible({ kind: "notice", text: "Approval approval_1: allow (user)", seq: 3 }), false);
  assert.equal(isVisible({ kind: "notice", text: "Approval approval_1: deny (timeout)", seq: 3 }), true);
});

test("turn summaries say what was verified and what was not", () => {
  seq = 0;
  const events = [
    ev("session.started", { root: "/p", mode: "default", rootThread: "th_1", restored: false }),
    ev("turn.started", { thread: "th_1", source: "user", request: "go" }),
    ev("evidence.recorded", { thread: "th_1", id: "E1", check: "test", scope: ".", exit: 0, passed: true, summary: "ok", durationMs: 5, tree: "t" }),
    ev("evidence.recorded", { thread: "th_1", id: "E2", check: "lint", scope: "pkg", exit: 1, passed: false, summary: "bad", durationMs: 5, tree: "t" }),
    ev("turn.finished", { thread: "th_1", text: "done", complete: false, rounds: 1, problems: ["T1 is pending"], questions: [] }),
  ];
  const view = reduceAll(events, initialView());
  const summary = turnSummary(view, "th_1", 2)!;
  assert.deepEqual(summary.verified, ["test (E1) passed"]);
  assert.deepEqual(summary.failedChecks, ["lint in pkg (E2) failed, exit 1"]);
  assert.deepEqual(summary.problems, ["T1 is pending"]);
  assert.equal(turnHeadline(summary), "Not complete after 1 gate round.");
  assert.equal(turnHeadline({ ...summary, complete: true, rounds: 0 }), "Done.");
  assert.equal(turnHeadline({ ...summary, aborted: true }), "Interrupted.");
});

test("cost, task and thread rows from a view", () => {
  seq = 0;
  const events = [
    ev("session.started", { root: "/p", mode: "default", rootThread: "th_1", restored: false }),
    ev("thread.spawned", { thread: "th_2", parent: "th_1", kind: "explore", name: "scout", isolation: "worktree", background: false, detach: false, mode: "plan", model: "small", goal: "look" }),
    ev("worktree.opened", { thread: "th_2", name: "wt-scout", path: "/p/.wt", branch: "lether/scout" }),
    ev("model.usage", { thread: "th_1", purpose: "turn", tokensIn: 1000, tokensOut: 100, cacheRead: 500, cacheCreation: 0 }),
    ev("model.usage", { thread: "th_2", purpose: "turn", tokensIn: 200, tokensOut: 20, cacheRead: 0, cacheCreation: 0 }),
    ev("ledger.changed", { revision: 2, tasks: [
      { id: "T1", title: "Fix", status: "blocked", owner: "th_1", dependsOn: [], accept: [], evidence: [], reason: "needs a key", question: "Which key?" },
      { id: "T2", title: "Test", status: "pending", owner: "th_1", dependsOn: ["T1"], accept: ["test"], evidence: [] },
    ] }),
  ];
  const view = reduceAll(events, initialView());
  const cost = costReport(view);
  assert.match(cost, /^main: 1\.0k in · 100 out · cache 50%$/m);
  assert.match(cost, /^scout \(th_2\): 200 in · 20 out · cache 0%$/m);
  assert.match(cost, /^total: 1\.2k in · 120 out/m);
  const rows = taskRows(view.ledger!.tasks);
  assert.equal(rows[0]!.text, "[!] T1 Fix");
  assert.equal(rows[0]!.needs, "blocked: needs a key; asks: Which key?");
  assert.equal(rows[1]!.needs, "needs test; after T1");
  const threads = threadRows(view);
  assert.equal(threads.length, 2);
  assert.equal(threads[1]!.depth, 1);
  assert.match(threads[1]!.text, /scout \[explore\] · running · small · 220 tok · worktree wt-scout: open/);
});
