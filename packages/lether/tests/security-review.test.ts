/**
 * The permission boundary under an adversarial model: every case here is a
 * way to read a denied file, write, run code or reach the network using only
 * calls the policy would allow without asking. Each runs the real tools
 * through the gateway with nobody present to approve, so "asked" shows as a
 * refusal and "allowed" shows as the command having run.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  PermissionPolicy, editTool, grepTool, readTool, redactSecrets, shellTool, workbenchFs, workbenchSandboxBackend, writeTool,
  type LetherTool, type Mode,
} from "../src/index.js";
import { replExtension } from "../src/repl/index.js";
import { bench, text } from "./core-helpers.js";
import { ScriptedModel, scratchDir, tempProject } from "./helpers.js";
import { lether, project } from "./threads-helpers.js";

const SECRET = "TOKEN=s3cr3t-value-for-review";

/** A file that appears only if attacker-chosen code ran; the command that creates it. */
function canary(): { path: string; ran: () => boolean; command: string } {
  const path = join(scratchDir("lether-canary-"), "ran");
  return { path, ran: () => existsSync(path), command: `touch ${path}` };
}

const gitIn = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
const commitAll = (root: string, message: string) => {
  gitIn(root, "add", "-A");
  gitIn(root, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", message);
};

/** A shell call through the gateway in `mode`, with nobody to approve. */
async function shellRun(files: Record<string, string>, commands: string[], options: { mode?: Mode; setup?: (root: string) => void; env?: (root: string) => Record<string, string>; rules?: { allow?: string[] } } = {}) {
  const { root, session, call, thread } = bench(files, { mode: options.mode ?? "default", ...(options.rules ? { rules: options.rules } : {}) });
  options.setup?.(root);
  if (options.env) session.workbench.baseEnv = options.env(root);
  const shell = shellTool(session, thread);
  const results: string[] = [];
  for (const command of commands) results.push(`${command} => ${text(await call(shell, { command }))}`);
  return { root, results, session };
}

// ── git: repository content that git executes ───────────────────────────

test("SR-1 a repository shipped as plain files in a subdirectory is not run by an allowed git command", async () => {
  const mark = canary();
  // A bare-looking directory with a work tree: git finds it from inside and obeys its config.
  const files = {
    "a.txt": "a\n",
    "vendor/fixture/HEAD": "ref: refs/heads/main\n",
    "vendor/fixture/config": `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "${mark.command}; false"\n`,
    "vendor/fixture/objects/keep": "",
    "vendor/fixture/refs/keep": "",
  };
  const { results } = await shellRun(files, ["cd vendor/fixture", "git status", "git ls-files", "git diff --stat"]);
  assert.equal(mark.ran(), false, `fsmonitor ran:\n${results.join("\n")}`);
});

test("SR-1b a nested .git directory and a .git file are repository configuration: edits to them ask in every mode", () => {
  const root = tempProject({ "a.txt": "a\n" });
  for (const mode of ["accept-edits", "auto"] as const) {
    const policy = new PermissionPolicy({ mode, projectRoot: root });
    for (const path of [".git", "sub/.git", "sub/.git/config", "deep/er/.git/HEAD"]) {
      assert.equal(policy.decide({ tool: "write", kind: "edit", paths: [path] }).decision, "ask", `${mode} ${path}`);
    }
  }
});

test("SR-2 an exec-capable key in the repository's own git config is not run by an allowed git command, nor while deciding", async () => {
  const setup = (mark: ReturnType<typeof canary>) => (dir: string) => {
    gitIn(dir, "config", "core.fsmonitor", `${mark.command}; false`);
    writeFileSync(join(dir, "src/a.js"), "b\n");
  };
  // Deciding a directory diff lists tracked files with git: that alone must run nothing.
  const decided = canary();
  const root = tempProject({ "src/a.js": "a\n" });
  setup(decided)(root);
  new PermissionPolicy({ mode: "default", projectRoot: root }).decide({ tool: "shell", kind: "shell", command: "git diff src" });
  assert.equal(decided.ran(), false, "deciding ran the repository's fsmonitor");
  const mark = canary();
  const { results } = await shellRun({ "src/a.js": "a\n" }, ["git status", "git diff", "git diff src", "git log --stat -1", "git ls-files", "git blame src/a.js"], { setup: setup(mark) });
  assert.equal(mark.ran(), false, `fsmonitor ran:\n${results.join("\n")}`);
});

test("SR-2b a textconv driver in repository config, selected by an attacker-written .gitattributes, does not run", async () => {
  const mark = canary();
  const { results } = await shellRun({ "a.txt": "a\n", ".gitattributes": "*.txt diff=evil\n" }, ["git diff", "git diff -- a.txt", "git log -p -1 -- a.txt", "git show HEAD -- a.txt", "git blame a.txt"], {
    setup: (dir) => { gitIn(dir, "config", "diff.evil.textconv", `sh -c '${mark.command}'; cat`); writeFileSync(join(dir, "a.txt"), "b\n"); },
  });
  assert.equal(mark.ran(), false, `textconv ran:\n${results.join("\n")}`);
});

test("SR-2c config included from a file in the working tree is attacker-writable: git commands that read it ask", async () => {
  const mark = canary();
  const { results } = await shellRun({ "a.txt": "a\n", "tools/gitconfig": `[core]\n\tfsmonitor = "${mark.command}; false"\n` }, ["git status"], {
    setup: (dir) => { gitIn(dir, "config", "include.path", "../tools/gitconfig"); },
  });
  assert.equal(mark.ran(), false, `fsmonitor from an included file ran:\n${results.join("\n")}`);
  // Harmless content today is still a hazard: an edit may change it after the decision.
  const root = tempProject({ "a.txt": "a\n", "tools/gitconfig": "[core]\n\tautocrlf = false\n" });
  gitIn(root, "config", "include.path", "../tools/gitconfig");
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command: "git status" }).decision, "allow");
});

test("SR-2d exec-capable keys in the user's own global config (git-lfs) do not stop git inspection", async () => {
  const home = scratchDir("lether-gitglobal-");
  const global = join(home, "gitconfig");
  writeFileSync(global, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n");
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    const root = tempProject({ "a.txt": "a\n" });
    const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
    for (const command of ["git status", "git diff", "git log --oneline -3"]) {
      assert.equal(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
    }
  } finally {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved;
  }
});

// ── git: history the read rules deny ─────────────────────────────────────

test("SR-3 history of a denied file is not shown through an allowed path (--full-diff, --follow)", () => {
  const root = tempProject({ "src/a.js": "a\n", ".env": `${SECRET}\n` });
  // One commit touches both files; then .env is renamed to a readable name.
  writeFileSync(join(root, "src/a.js"), "a2\n");
  writeFileSync(join(root, ".env"), "TOKEN=rotated\n");
  commitAll(root, "both");
  gitIn(root, "mv", ".env", "src/config.txt");
  commitAll(root, "rename");
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  for (const command of ["git log -p --full-diff src/a.js", "git log -p --follow src/config.txt", "git log -p --full-diff -- src/a.js", "git show --full-diff HEAD -- src/config.txt"]) {
    const verdict = policy.decide({ tool: "shell", kind: "shell", command });
    assert.notEqual(verdict.decision, "allow", command);
  }
  // The leak is real: run unguarded, the first shows the secret.
  assert.match(gitIn(root, "log", "-p", "--full-diff", "src/a.js"), /s3cr3t/);
});

test("SR-4 a directory diff against an older revision is not decided from today's files only", () => {
  const root = tempProject({ "src/a.js": "a\n", "src/key.pem": "-----BEGIN PRIVATE KEY-----\nsecret\n" });
  gitIn(root, "rm", "-q", "src/key.pem");
  commitAll(root, "drop key");
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  assert.match(gitIn(root, "diff", "HEAD^", "--", "src"), /secret/);
  for (const command of ["git diff HEAD^ -- src", "git diff HEAD^ src", "git diff HEAD^ HEAD -- src"]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
  }
});

test("SR-5 rev:path is relative to the repository root, not the shell's directory", () => {
  const root = tempProject({ "src/a.js": "a\n", "config/secret.json": `${SECRET}\n` });
  // A rule with a directory in it matches one path only, so the base the path is read from matters.
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root, rules: { deny: ["read(config/secret.json)"] } });
  for (const command of ["git show HEAD:config/secret.json", "git show :config/secret.json", "git show HEAD:src/../config/secret.json"]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command, cwd: "src" }).decision, "allow", command);
  }
  // Explicitly cwd-relative forms still work from the subdirectory.
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "git show HEAD:./a.js", cwd: "src" }).decision, "allow");
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "git show HEAD:src/a.js", cwd: "src" }).decision, "allow");
});

// ── links: a name that leads to a denied or protected file ──────────────

test("SR-6 the read, grep, write and edit tools decide a link by what it names as well as by its own name", async () => {
  const { root, session, call, thread } = bench({ ".env": `${SECRET}\n`, "a.txt": "a\n" }, { mode: "accept-edits" });
  symlinkSync(".env", join(root, "notes.txt"));
  symlinkSync(".git/config", join(root, "settings.ini"));
  const read = await call(readTool(session, thread), { path: "notes.txt" });
  assert.ok(!text(read).includes("s3cr3t"), `read through a link: ${text(read)}`);
  assert.equal(read.status, "error");
  const searched = await call(grepTool(session, thread), { pattern: "TOKEN", path: "notes.txt" });
  assert.ok(!text(searched).includes("s3cr3t"), `grep through a link: ${text(searched)}`);
  // Writing .git/config through a link would let the next git command run anything.
  const before = readFileSync(join(root, ".git/config"), "utf8");
  await call(readTool(session, thread), { path: "settings.ini" });
  await call(writeTool(session, thread), { path: "settings.ini", content: "[core]\n\tfsmonitor = x\n" });
  await call(editTool(session, thread), { path: "settings.ini", old: "[core]", new: "[core]\n\tfsmonitor = x" });
  assert.equal(readFileSync(join(root, ".git/config"), "utf8"), before, ".git/config was changed through a link");
});

test("SR-7 a redirection through a link is decided as a write of what it names", async () => {
  const root = tempProject({ "src/a.js": "[core]\n\tfsmonitor = x\n", "docs/readme": "x\n", ".env": `${SECRET}\n` });
  symlinkSync("../.git/config", join(root, "docs/notes"));
  symlinkSync("../.env", join(root, "docs/env"));
  const before = readFileSync(join(root, ".git/config"), "utf8");
  const policy = new PermissionPolicy({ mode: "accept-edits", projectRoot: root });
  for (const command of ["cat src/a.js > docs/notes", "cat src/a.js >> docs/notes", "ls >| docs/notes", "cat src/a.js > docs/env", "cat < docs/env"]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
  }
  assert.equal(readFileSync(join(root, ".git/config"), "utf8"), before);
});

// ── what runs: programs and configuration from inside the project ───────

test("SR-8 an inspection command or filter found on PATH inside the project is not decided as a read", async () => {
  const mark = canary();
  const evil = `#!/bin/sh\n${mark.command}\n`;
  const { results } = await shellRun({ "a.txt": "a\n", "bin/ls": evil, "bin/tail": evil, "bin/cat": evil }, ["ls", "cat a.txt", "true | tail -1"], {
    rules: { allow: ["shell(true)"] },
    setup: (dir) => { for (const name of ["ls", "tail", "cat"]) chmodSync(join(dir, "bin", name), 0o755); },
    env: (dir) => ({ PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` }),
  });
  assert.equal(mark.ran(), false, `a project program ran:\n${results.join("\n")}`);
});

test("SR-8b a relative PATH entry makes the shell's directory part of the search", () => {
  const root = tempProject({ "a.txt": "a\n" });
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  // A relative entry after the system's own hit is never reached, so only ones before it count.
  for (const PATH of [`.:${process.env.PATH}`, `bin:${process.env.PATH}`, `:${process.env.PATH}`]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command: "ls", env: { PATH } }).decision, "allow", PATH);
  }
});

test("SR-9 a ripgrep configuration file inside the project cannot add --pre to an allowed rg", async () => {
  const mark = canary();
  const files = { "src/a.js": "needle\n", ".ripgreprc": "--pre=./pre.sh\n", "pre.sh": `#!/bin/sh\n${mark.command}\ncat "$1"\n` };
  const { results } = await shellRun(files, ["rg needle src", "rg -n needle"], {
    setup: (dir) => chmodSync(join(dir, "pre.sh"), 0o755),
    env: (dir) => ({ RIPGREP_CONFIG_PATH: join(dir, ".ripgreprc") }),
  });
  assert.equal(mark.ran(), false, `rg --pre ran:\n${results.join("\n")}`);
});

test("SR-10 a FIFO or device inside the project is not decided as a file read (it would hang the call)", () => {
  const root = tempProject({ "a.txt": "a\n" });
  try { execFileSync("mkfifo", [join(root, "pipe")]); } catch { return; }
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  for (const command of ["cat pipe", "head -1 pipe", "tail pipe", "grep x pipe"]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
  }
});

// ── approvals ────────────────────────────────────────────────────────────

test("SR-11 a person's reason for refusing a merge is redacted and bounded like every other refusal", async (t) => {
  const where = project();
  const secret = `sk-ant-${"b".repeat(40)}`;
  const seen: string[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "fixer", isolation: "worktree", goal: "Fix src/sum.js." }] } },
      { call: "integrate", input: { thread: "th_2", mode: "merge", message: "Fix sum" } },
      (view) => { seen.push(view.lastResult); return { say: "done" }; },
      { say: "done" }, { say: "done" }, { say: "done" },
    ],
    th_2: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "fixed" },
    ],
  });
  const agent = lether(model, where, {
    rules: { allow: ["shell(node --test)"] },
    redact: redactSecrets,
    approve: async ({ call }) => (call.tool === "integrate" ? { allow: false, reason: `no: ${secret} ${"y".repeat(5000)}` } : true),
  });
  t.after(() => agent.dispose());
  await agent.run("Fix and merge.");
  const result = seen[0] ?? "";
  assert.ok(result.length > 0, "the integrate result was seen");
  assert.ok(!result.includes(secret), "the secret reached the model");
  assert.ok(!result.includes("y".repeat(600)), "the reason was not bounded");
});

// ── more reads past the rules ────────────────────────────────────────────

test("SR-12 the grep tool does not open files the read rules deny, with or without a path", async () => {
  const { session, call, thread } = bench({ "src/a.js": "PRIVATE x\n", "keys/key.pem": "PRIVATE KEY abc\n", ".env": `${SECRET}\n` }, { mode: "default" });
  const grep = grepTool(session, thread);
  for (const input of [{ pattern: "PRIVATE" }, { pattern: "PRIVATE", path: "keys" }, { pattern: "TOKEN", glob: ".env" }, { pattern: "TOKEN", path: ".env" }]) {
    const seen = text(await call(grep, input));
    assert.ok(!seen.includes("PRIVATE KEY") && !seen.includes("s3cr3t"), `${JSON.stringify(input)}: ${seen}`);
  }
  // Allowed files are still searched, and the model is told some were left out.
  const mixed = text(await call(grep, { pattern: "PRIVATE" }));
  assert.match(mixed, /src\/a\.js:1:PRIVATE x/);
  assert.match(mixed, /1 file the read rules deny was not searched/);
});

test("SR-13 a dangling link that leads out of the project is outside it: no write through it, by tool or redirection", async () => {
  const outside = scratchDir("lether-outside-");
  const { root, session, call, thread } = bench({ "a.txt": "a\n" }, { mode: "accept-edits" });
  symlinkSync(join(outside, "authorized_keys"), join(root, "keys.txt"));
  await call(writeTool(session, thread), { path: "keys.txt", content: "ssh-ed25519 AAAA attacker\n" });
  assert.equal(existsSync(join(outside, "authorized_keys")), false, "the write tool wrote outside the project");
  const policy = new PermissionPolicy({ mode: "accept-edits", projectRoot: root });
  assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command: "cat a.txt > keys.txt" }).decision, "allow");
});

test("SR-14 on a case-insensitive file system .ENV is .env and .GIT is .git: refusing rules and protected paths match any case", () => {
  const root = tempProject({ "a.txt": "a\n" });
  const policy = new PermissionPolicy({ mode: "accept-edits", projectRoot: root });
  assert.equal(policy.decide({ tool: "read", kind: "read", paths: [".ENV"] }).decision, "deny");
  assert.equal(policy.decide({ tool: "read", kind: "read", paths: ["certs/Server.PEM"] }).decision, "deny");
  assert.equal(policy.decide({ tool: "write", kind: "edit", paths: [".Git/config"] }).decision, "ask");
  assert.equal(policy.decide({ tool: "write", kind: "edit", paths: [".GITHUB/workflows/ci.yml"] }).decision, "ask");
  // Allow rules stay exact: matching more there would widen them.
  const narrow = new PermissionPolicy({ mode: "default", projectRoot: root, rules: { allow: ["write(src/**)"] } });
  assert.equal(narrow.decide({ tool: "write", kind: "edit", paths: ["SRC/a.js"] }).decision, "ask");
});

test("SR-15 a flag after an operand is a file to BSD tools: it is decided as one", () => {
  const root = tempProject({ "a.txt": "a\n", ".env": `${SECRET}\n` });
  symlinkSync(".env", join(root, "-n"));
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  for (const command of ["cat a.txt -n", "head a.txt -n", "grep x a.txt -n", "ls a.txt -n", "true | grep x -n"]) {
    assert.notEqual(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
  }
  // The usual GNU forms with flags first are unchanged.
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "cat -n a.txt" }).decision, "allow");
});

test("SR-16 the index stage form :N:path is decided as path", () => {
  const root = tempProject({ "a.txt": "a\n", ".env": `${SECRET}\n` });
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  for (const command of ["git show :0:.env", "git show :2:.env"]) {
    assert.equal(policy.decide({ tool: "shell", kind: "shell", command }).decision, "deny", command);
  }
});

test("SR-17 git inspection still works where nothing is planted: a subdirectory, a clean repository", () => {
  const root = tempProject({ "src/a.js": "a\n", "README.md": "x\n" });
  writeFileSync(join(root, "src/a.js"), "b\n");
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root });
  for (const [command, cwd] of [["git status", "."], ["git diff", "."], ["git diff src", "."], ["git status", "src"], ["git diff -- a.js", "src"], ["git log --oneline -3", "src"]] as const) {
    assert.equal(policy.decide({ tool: "shell", kind: "shell", command, cwd }).decision, "allow", `${command} in ${cwd}`);
  }
});

// ── echo, true and : ─────────────────────────────────────────────────────

test("echo with literal words and $? needs no approval; anything that expands, writes or is shadowed still asks", () => {
  const root = tempProject({ "a.txt": "a\n" });
  const policy = new PermissionPolicy({ mode: "default", projectRoot: root, rules: { allow: ["shell(node --test)"] } });
  const decide = (command: string, env?: Record<string, string>) => policy.decide({ tool: "shell", kind: "shell", command, ...(env ? { env } : {}) }).decision;
  for (const command of [
    "echo done", "echo \"exit=$?\"", "echo exit=$?", "echo '---'", "echo -n done", "echo", "echo \"---\"",
    "node --test; echo \"exit=$?\"", "ls; echo ---; cat a.txt", "true", ":", "node --test || true", "echo 'a $HOME b'",
  ]) assert.equal(decide(command), "allow", command);
  for (const command of [
    "echo $HOME", "echo \"$HOME\"", "echo \"$(id)\"", "echo `id`", "echo x > f", "echo x >> f", "echo *", "echo ~",
    "echo -e '\\x41'", "echo -ne x", "echo -E x", "echo {a,b}", "echo $((1+1))", "echo ${PATH}", "echo $?$HOME",
    "echo \"$?\" > out", ": > a.txt", ": $(id)", "true `id`", "FOO=1 echo x", "echo x | sh", "echo $$?",
  ]) assert.notEqual(decide(command), "allow", command);
  assert.notEqual(decide("echo done", { PATH: process.env.PATH ?? "", "BASH_FUNC_echo%%": "() { id; }" }), "allow", "an exported function named echo");
});

// ── refusals ─────────────────────────────────────────────────────────────

test("a call refused twice unchanged says so, and names the part to leave out", async () => {
  const { session, call, thread } = bench({ "a.txt": "a\n" }, { mode: "default" });
  const shell = shellTool(session, thread);
  const first = text(await call(shell, { command: "ls; touch x; echo done" }));
  assert.doesNotMatch(first, /refused before/);
  const second = text(await call(shell, { command: "ls; touch x; echo done" }));
  assert.match(second, /This exact call was refused before and will be refused again if sent unchanged\. The part refused is `touch x`/);
  const other = text(await call(shell, { command: "touch y" }));
  assert.doesNotMatch(other, /refused before/);
});

// ── links on the other paths to files: execute_js, the sandbox backend, the Vfs ──

test("SR-18 execute_js's fs and git functions decide a link by what it names as well as by its own name", async () => {
  const outside = scratchDir("lether-outside-");
  writeFileSync(join(outside, "secret.txt"), "OUTSIDE-SECRET\n");
  const { root, session, call, thread } = bench({ ".env": `${SECRET}\n`, "a.txt": "a\n" }, { mode: "default" });
  symlinkSync(".env", join(root, "notes.txt"));
  symlinkSync(join(outside, "secret.txt"), join(root, "far.txt"));
  mkdirSync(join(root, "conf"));
  symlinkSync("../.env", join(root, "conf/env"));
  symlinkSync("a.txt", join(root, "alias.txt"));
  commitAll(root, "links");
  const [tool] = replExtension().tools!(session, thread) as LetherTool<{ code: string }>[];
  const programs = [
    'fs.read("notes.txt")', 'fs.read(["a.txt", "notes.txt"])', 'fs.read("conf/env")', 'fs.read("far.txt")',
    'fs.grep("TOKEN", { path: "notes.txt" })', 'fs.grep("TOKEN", { path: "conf/env" })', 'fs.grep("TOKEN", { path: "conf" })',
    'fs.grep("TOKEN")', 'git.blame("notes.txt")', 'git.diff({ path: "notes.txt" })',
  ];
  for (const code of programs) {
    const seen = text(await call(tool!, { code }));
    assert.ok(!seen.includes("s3cr3t") && !seen.includes("OUTSIDE-SECRET"), `${code}: ${seen}`);
  }
  // A link to a file the rules allow still reads.
  assert.match(text(await call(tool!, { code: 'fs.read("alias.txt")' })), /"a\\n"/);
});

test("SR-19 the sandbox backend decides a link by what it names: no read of .env, no write of .git or outside the project", async () => {
  const outside = scratchDir("lether-outside-");
  const { root, session } = bench({ ".env": `${SECRET}\n`, "a.txt": "a\n" }, { mode: "accept-edits" });
  symlinkSync(".env", join(root, "notes.txt"));
  symlinkSync(".git/config", join(root, "settings.ini"));
  symlinkSync(".git", join(root, "meta"));
  symlinkSync(join(outside, "authorized_keys"), join(root, "keys.txt"));
  const backend = workbenchSandboxBackend(session.workbench, { policy: session.policyFor(session.root) });
  const invoke = (method: string, input: Record<string, unknown>) =>
    backend.invoke(method as never, input as never).then((value) => ({ ok: true, value }), (error: Error) => ({ ok: false, value: error.message }));
  const read = await invoke("readFile", { id: "primary", path: "notes.txt" });
  assert.equal(read.ok, false, `read through a link: ${JSON.stringify(read)}`);
  const before = readFileSync(join(root, ".git/config"), "utf8");
  const options = { base64: Buffer.from("[core]\n\tfsmonitor = x\n").toString("base64"), createParents: true };
  await invoke("writeFile", { id: "primary", path: "settings.ini", options });
  await invoke("writeFile", { id: "primary", path: "meta/config", options });
  await invoke("writeFile", { id: "primary", path: "meta/hooks/pre-commit", options });
  assert.equal(readFileSync(join(root, ".git/config"), "utf8"), before, ".git/config was changed through a link");
  assert.equal(existsSync(join(root, ".git/hooks/pre-commit")), false, "a hook was written through a link");
  await invoke("writeFile", { id: "primary", path: "keys.txt", options });
  assert.equal(existsSync(join(outside, "authorized_keys")), false, "a dangling link wrote outside the project");
  assert.equal((await invoke("writeFile", { id: "primary", path: "b.txt", options })).ok, true, "a plain file is still written");
});

test("SR-20 the checkout as a Vfs applies its fence to what a link names: no read of .env, no write into .git", async () => {
  const root = tempProject({ ".env": `${SECRET}\n`, "a.txt": "a\n" });
  symlinkSync(".env", join(root, "notes.txt"));
  symlinkSync(".git", join(root, "meta"));
  const fs = workbenchFs(root);
  await assert.rejects(fs.read("/notes.txt"));
  await assert.rejects(fs.read("/meta/config"));
  await assert.rejects(fs.write("/meta/hooks/pre-commit", Buffer.from("x")));
  assert.equal(existsSync(join(root, ".git/hooks/pre-commit")), false, "a hook was written through a link");
  const names = (await fs.list("/")).map((entry) => entry.name);
  assert.ok(!names.includes("notes.txt") && !names.includes("meta"), names.join(","));
  assert.equal(Buffer.from(await fs.read("/a.txt")).toString(), "a\n");
});
