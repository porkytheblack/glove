import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defineFn } from "glove-js";
import { z } from "zod";
import { editTool, readTool, writeTool } from "../src/index.js";
import { describeTool, DEFAULT_LIMITS, replExtension, ReplRegistry } from "../src/repl/index.js";
import { REPL_PROJECT, replSession, run } from "./repl-helpers.js";

/** The program's value: the first block of the result text. */
function value(text: string): unknown {
  return JSON.parse(text.split("\n\n")[0]!);
}

test("fs functions read, list, glob, grep and stat with root-relative paths", async () => {
  const session = replSession();
  const result = await run(session, `
    const hits = fs.grep("parseConfig\\\\(", { glob: "*.ts" });
    ({
      files: [...new Set(hits.map((h) => h.path))].sort(),
      first: hits.find((h) => h.path === "src/server.ts"),
      slice: fs.read("src/cli.ts", { offset: 4, limit: 2 }),
      many: fs.read(["src/util.ts", "src/util.ts"]).length,
      list: fs.list("src").map((e) => e.name + ":" + e.kind),
      glob: fs.glob("src/**/*.ts").length,
      stat: fs.stat("src/util.ts").size,
      none: fs.stat("src/missing.ts"),
    })
  `);
  assert.equal(result.ok, true, result.text);
  assert.deepEqual(value(result.text), {
    files: ["src/cli.ts", "src/config.ts", "src/server.ts"],
    first: { path: "src/server.ts", line: 3, text: "export const config = parseConfig(\"{}\");" },
    slice: "const a = parseConfig(\"{}\");\nconst b = parseConfig(\"[]\");",
    many: 2,
    list: ["cli.ts:file", "config.ts:file", "server.ts:file", "util.ts:file"],
    glob: 4,
    stat: 28,
    none: null,
  });
  assert.match(result.text, /calls: fs\.grep×1, fs\.read×2, fs\.list×1, fs\.glob×1, fs\.stat×2/);
});

test("a program cannot reach the host: no process, require, import, fetch, constructors or write functions", async () => {
  const session = replSession();
  const attempts: Array<[string, RegExp]> = [
    ["process.env", /process is not available/],
    ["require('fs')", /require is not available/],
    ["import fs2 from 'node:fs'", /import is not supported/],
    ["fetch('http://example.com')", /fetch|not defined|unknown/i],
    ["fs.read.constructor", /access to 'constructor' is not allowed/],
    ["[].constructor.constructor('return process')()", /access to 'constructor' is not allowed/],
    ["globalThis", /globalThis is not available/],
    ["fs.read = () => 1", /read-only/],
    ["fs = {}", /constant/],
    ["fs.write('a.txt', 'x')", /no method 'write'|not a function|write/],
    ["git.commit()", /commit/],
    ["eval('1')", /eval is not available/],
    ["new Function('return 1')", /Function/],
  ];
  for (const [code, pattern] of attempts) {
    const result = await run(session, code);
    assert.equal(result.ok, false, `${code} should fail: ${result.text}`);
    assert.match(result.text, pattern, code);
  }
  assert.ok(!existsSync(join(session.workbench.root, "a.txt")));
  assert.deepEqual(Object.keys(replExtension().registry.groups()[0]!.functions).sort(), ["glob", "grep", "list", "read", "stat"]);
  assert.deepEqual(Object.keys(replExtension().registry.groups()[1]!.functions).sort(), ["blame", "diff", "log", "show", "status"]);
});

test("the read rules hold inside a program: .env, escapes, links, user denies and asks are refused and reported", async () => {
  const outside = mkdtempSync(join(tmpdir(), "lether-outside-"));
  writeFileSync(join(outside, "secret.txt"), "SENTINEL-OUTSIDE\n");
  const session = replSession({ ...REPL_PROJECT, "keys/deploy.txt": "SENTINEL-DENIED parseConfig\n", "notes/private.md": "SENTINEL-ASKED\n" }, {
    rules: { deny: ["read(keys/**)"], ask: ["read(notes/**)"] },
    // Someone is present to approve, and still a program cannot stop to ask.
    approve: () => true,
  });
  symlinkSync(outside, join(session.workbench.root, "link"));

  // A refusal the program catches is still reported.
  const caught = await run(session, `
    const tries = [".env", "../outside.txt", "${outside}/secret.txt", "link/secret.txt", "keys/deploy.txt", "notes/private.md"];
    tries.map((p) => { try { return fs.read(p); } catch (e) { return "refused"; } })
  `);
  assert.equal(caught.ok, true, caught.text);
  assert.deepEqual(value(caught.text), Array(6).fill("refused"));
  assert.match(caught.text, /refused inside the program:/);
  assert.match(caught.text, /fs\.read\(\.env\): Denied by rule read\(\.env\)/);
  assert.match(caught.text, /fs\.read\(\.\.\/outside\.txt\): \.\.\/outside\.txt is outside the project root/);
  assert.match(caught.text, /secret\.txt is outside the project root/);
  assert.match(caught.text, /link\/secret\.txt leaves the project root through a link/);
  assert.match(caught.text, /fs\.read\(keys\/deploy\.txt\): Denied by rule read\(keys\/\*\*\)/);
  assert.match(caught.text, /fs\.read\(notes\/private\.md\): Rule read\(notes\/\*\*\) asks first\..*cannot ask for approval/);
  assert.doesNotMatch(caught.text, /SENTINEL/);

  // Uncaught, the call fails with the reason.
  const uncaught = await run(session, "fs.read('.env')");
  assert.equal(uncaught.ok, false);
  assert.match(uncaught.text, /Not allowed: fs\.read\(\.env\): Denied by rule read\(\.env\)/);

  // Searches and listings of contents leave denied files out rather than leak them.
  const searched = await run(session, "fs.grep('SENTINEL|parseConfig').map((h) => h.path)");
  assert.equal(searched.ok, true, searched.text);
  assert.ok(!(value(searched.text) as string[]).includes("keys/deploy.txt"));
  assert.match(searched.text, /fs\.grep left out matches in \d+ files? the rules do not let you read/);
  assert.doesNotMatch(searched.text, /SENTINEL-DENIED|SENTINEL-SECRET/);

  for (const code of ["fs.grep('x', { path: '.env' })", "fs.stat('../x')", "fs.list('..')", "git.show('HEAD', '.env')", "git.blame('keys/deploy.txt')", "git.log({ path: '/etc' })"]) {
    const result = await run(session, code);
    assert.equal(result.ok, false, code);
    assert.match(result.text, /Not allowed/, code);
  }
});

test("the same rules apply to a thread in plan mode, and execute_js is allowed there", async () => {
  const session = replSession(REPL_PROJECT, { mode: "plan" });
  const result = await run(session, "fs.read('src/util.ts')");
  assert.equal(result.ok, true, result.text);
  assert.equal(value(result.text), "export const unrelated = 1;\n");
  assert.equal(session.policyFor(session.root).decide({ tool: "execute_js", kind: "read" }).decision, "allow");
});

test("reads in a program do not count as reads for edit: the model has not seen the file", async () => {
  const session = replSession();
  const read = await run(session, "fs.read('src/util.ts').length");
  assert.equal(read.ok, true);
  assert.equal(session.readHash("src/util.ts"), undefined);
  assert.ok(session.focusSet().includes("src/util.ts"), "the file is still in focus");
  const edit = editTool(session, session.root);
  const refused = await edit.run({ path: "src/util.ts", old: "1", new: "2" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /Read src\/util\.ts before changing it/);
  const write = await writeTool(session, session.root).run({ path: "src/util.ts", content: "gone\n" });
  assert.equal(write.ok, false);
  await readTool(session, session.root).run({ path: "src/util.ts" });
  assert.equal((await edit.run({ path: "src/util.ts", old: "1", new: "2" })).ok, true);
});

test("an endless loop is stopped by the step budget and reported as such", async () => {
  const session = replSession();
  const started = Date.now();
  const result = await run(session, "let i = 0; while (true) { i++; }");
  assert.equal(result.ok, false);
  assert.match(result.text, /stopped after 1000000 steps, its whole budget, as an endless or very long loop would be/);
  assert.ok(Date.now() - started < 20_000);
  const caught = await run(session, "try { while (true) {} } catch (e) { 'escaped' }");
  assert.equal(caught.ok, false, "the budget cannot be caught");
});

test("a slow program is stopped at its time limit, and call and read budgets hold even when caught", async () => {
  const session = replSession();
  const extension = replExtension();
  extension.registerFunctions("slow", {
    wait: { signature: "wait(ms) → true", run: (ctx, ms) => new Promise((resolve) => { const t = setTimeout(() => resolve(true), Number(ms)); ctx.signal.addEventListener("abort", () => { clearTimeout(t); resolve(false); }); }) },
  }, { description: "waits." });
  const timed = await run(session, "for (let i = 0; i < 100; i++) slow.wait(100); 'done'", { timeoutMs: 500 }, extension);
  assert.equal(timed.ok, false);
  assert.match(timed.text, /stopped after 500 ms, its time limit/);

  const calls = await run(session, "let n = 0; for (let i = 0; i < 50; i++) { try { fs.stat('src/util.ts'); n++; } catch (e) {} } n", { maxCalls: 10 });
  assert.equal(calls.ok, false);
  assert.match(calls.text, /more than 10 function calls, its limit/);

  const bytes = await run(session, "try { fs.read(['src/config.ts', 'src/server.ts', 'src/cli.ts']) } catch (e) { 'caught' }", { maxReadBytes: 100 });
  assert.equal(bytes.ok, false);
  assert.match(bytes.text, /read more than 100 bytes, its limit/);
});

test("the value and the printed output are bounded, with a note when cut", async () => {
  const session = replSession();
  const big = await run(session, "Array.from({ length: 150 }).map((_, i) => 'line ' + i + ' ' + 'x'.repeat(60))");
  assert.equal(big.ok, true);
  assert.match(big.text, /The value was cut at 8000 characters/);
  assert.ok(big.text.length < DEFAULT_LIMITS.maxValueChars + 1_000);

  const printed = await run(session, "for (let i = 0; i < 400; i++) console.log('row ' + i + ' ' + 'y'.repeat(40)); 'ok'", { maxPrintChars: 500 });
  assert.equal(printed.ok, true);
  assert.match(printed.text, /^"ok"/);
  assert.match(printed.text, /printed:\nrow 0 /);
  assert.match(printed.text, /console output cut at 500 characters/);
  assert.ok(printed.text.length < 1_500);

  const shortened = await run(session, "'z'.repeat(5000)");
  assert.match(shortened.text, /5000 chars total/);
  assert.match(shortened.text, /shortened/);
});

test("a top-level return is the result, and help() lists the functions", async () => {
  const session = replSession();
  const returned = await run(session, "const n = fs.glob('src/*.ts').length;\nif (n > 2) return { many: n };\nreturn { few: n };");
  assert.equal(returned.ok, true, returned.text);
  assert.deepEqual(value(returned.text), { many: 4 });
  const help = await run(session, "help('git')");
  assert.match(help.text, /git\.blame\(path, \{ from\?, to\? \}\)/);
  const syntax = await run(session, "const = 1");
  assert.equal(syntax.ok, false);
  assert.match(syntax.text, /The program failed: syntax error/);
});

test("git functions: status, log, blame, diff and show, with revs that cannot pass as options", async () => {
  const session = replSession({ ...REPL_PROJECT, ".gitignore": "node_modules\n" });
  const root = session.workbench.root;
  writeFileSync(join(root, "src/util.ts"), "export const unrelated = 2;\n");
  writeFileSync(join(root, ".env"), "API_KEY=SENTINEL-CHANGED\n");
  writeFileSync(join(root, "src/new.ts"), "new\n");
  const result = await run(session, `({
    status: git.status(),
    log: git.log({ limit: 5 }).map((c) => c.subject),
    blame: git.blame("src/cli.ts", { from: 4, to: 5 }).map((l) => l.line + ":" + l.author + ":" + l.text),
    diff: git.diff(),
    pathDiff: git.diff({ path: "src/util.ts" }).includes("+export const unrelated = 2;"),
    show: git.show("HEAD", "src/util.ts"),
  })`);
  assert.equal(result.ok, true, result.text);
  const got = value(result.text) as { status: { branch: string; files: Array<{ path: string; status: string }> }; log: string[]; blame: string[]; diff: string; pathDiff: boolean; show: string };
  assert.equal(got.status.branch, "main");
  assert.deepEqual(got.status.files.map((file) => `${file.status}|${file.path}`).sort(), [" M|.env", " M|src/util.ts", "??|src/new.ts"]);
  assert.deepEqual(got.log, ["initial"]);
  assert.deepEqual(got.blame, ["4:Test:const a = parseConfig(\"{}\");", "5:Test:const b = parseConfig(\"[]\");"]);
  assert.match(got.diff, /\+export const unrelated = 2;/);
  assert.doesNotMatch(result.text, /SENTINEL/, "the diff leaves out .env");
  assert.match(result.text, /git\.diff left out 1 file the rules do not let you read/);
  assert.equal(got.pathDiff, true);
  assert.equal(got.show, "export const unrelated = 1;\n");

  const marker = join(mkdtempSync(join(tmpdir(), "lether-git-")), "written");
  for (const code of [`git.diff({ from: "--output=${marker}" })`, "git.show('HEAD:.env', 'src/util.ts')", "git.diff({ from: 'HEAD..HEAD' })"]) {
    const refused = await run(session, code);
    assert.equal(refused.ok, false, code);
    assert.match(refused.text, /must be a branch, tag, commit or rev/, code);
  }
  assert.ok(!existsSync(marker));
});

test("git functions say so plainly outside a repository", async () => {
  const session = replSession({ "a.txt": "a\n" });
  rmSync(join(session.workbench.root, ".git"), { recursive: true, force: true });
  const result = await run(session, "git.status()");
  assert.equal(result.ok, false);
  assert.match(result.text, /not a git repository/);
});

test("the registry: other groups, ToolFns that must be read-only, rules on their names, and the description budget", async () => {
  const registry = new ReplRegistry();
  assert.throws(() => registry.register("Math", { a: { signature: "a()", run: () => 1 } }, { description: "x" }), /cannot name a group/);
  assert.throws(() => registry.register("ok", { constructor: { signature: "c()", run: () => 1 } }, { description: "x" }), /not a name a program can call/);
  const writer = defineFn({ name: "tracker__create_issue", input: z.object({ title: z.string() }), readOnlyHint: false, handler: () => ({ id: 1 }) });
  assert.throws(() => registry.register("tracker", [writer], { description: "x" }), /not marked read-only/);
  const unknown = defineFn({ name: "tracker__mystery", handler: () => 1 });
  assert.throws(() => registry.register("tracker", [unknown], { description: "x" }), /not marked read-only/);

  const extension = replExtension();
  const listIssues = defineFn({
    name: "tracker__list_issues",
    description: "List issues.",
    input: z.object({ state: z.string(), limit: z.number().optional() }),
    readOnlyHint: true,
    handler: (args) => [{ id: 1, state: args.state }, { id: 2, state: args.state }],
  });
  const getIssue = defineFn({ name: "tracker__get_issue", input: z.object({ id: z.number() }), readOnlyHint: true, handler: (args) => ({ id: args.id }) });
  extension.registerFunctions("tracker", [listIssues, getIssue], { description: "the issue tracker." });
  assert.throws(() => extension.registerFunctions("tracker", [listIssues], { description: "again" }), /already has a group named tracker/);

  const session = replSession(REPL_PROJECT, { rules: { deny: ["tracker__get_issue"] } });
  const listed = await run(session, "tracker.list_issues({ state: 'open' }).length", {}, extension);
  assert.equal(listed.ok, true, listed.text);
  assert.equal(value(listed.text), 2);
  const missing = await run(session, "tracker.list_issues({})", {}, extension);
  assert.match(missing.text, /tracker\.list_issues needs 'state'/);
  const denied = await run(session, "tracker.get_issue({ id: 1 })", {}, extension);
  assert.equal(denied.ok, false);
  assert.match(denied.text, /Not allowed: tracker\.get_issue\(\): Denied by rule tracker__get_issue/);

  const description = describeTool(extension.registry.groups(), DEFAULT_LIMITS, 4_000);
  assert.match(description, /fs\.read\(path, \{ offset\?, limit\? \}\) → string/);
  assert.match(description, /git\.show\(rev, path\) → string/);
  assert.match(description, /tracker\.list_issues\(\{state: string, limit\?: number\}\)/);
  assert.match(description, /Example:\nconst hits = fs\.grep/);
  const tight = describeTool(extension.registry.groups(), DEFAULT_LIMITS, 1_500);
  assert.doesNotMatch(tight, /tracker\.list_issues/);
  assert.match(tight, /tracker: the issue tracker\. \(2 functions; help\("tracker"\) lists them\)/);
});
