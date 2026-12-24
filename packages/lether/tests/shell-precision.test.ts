/**
 * Shell lines that only read, print or write a file in the project, decided
 * precisely enough that a headless run does not refuse them, and the near
 * misses an attacker-controlled repository or a confused model would try
 * next. Each line is decided as the gateway decides it: the shell tool's own
 * description of the call (working directory, checkout, session environment)
 * against the session's policy over a project on disk. Where a line is run,
 * it runs through the gateway with nobody present to approve, so "asked"
 * shows as a refusal and "allowed" as the command having run.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether, shellTool, splitCommand, type Mode, type Verdict } from "../src/index.js";
import { loadSettings, resolveProject } from "../src/config/index.js";
import { bench, text } from "./core-helpers.js";
import { json, tempHome } from "./config-helpers.js";
import { ScriptedModel, scratchDir, tempProject, tempState } from "./helpers.js";

/** The rules of the benchmark runs these lines came from. */
const BENCH_RULES = ["shell(node *)", "shell(python3 *)", "shell(cd *)", "shell(ls *)", "shell(mkdir *)", "shell(fc-list *)", "shell(pdfinfo *)"];

const SOURCES = {
  "sources/a.md": "# a\npost mindshare\n",
  "sources/b.md": "# b\nMost-used creative AI tools\n",
  "sources/research/c.md": "# c\n",
  "sources/2026/d.md": "# d\nline\n",
  "sources/2026/e.md": "# e\n",
  "sources/openrouter-state-of-ai.txt": "state\n",
  "sources/contra.md": "post mindshare\nnothing\ntop 25 tools\n",
  "a.txt": "alpha\n$HOME\n",
  "x": "pattern\n",
  ".env": "TOKEN=not-a-real-token\n",
};

type RigOptions = { mode?: Mode; rules?: { allow?: string[]; ask?: string[]; deny?: string[] }; readRoots?: string[]; setup?: (root: string) => void };

/** A session over a project, and the shell line decided and run as the gateway does it. */
function rig(files: Record<string, string> = SOURCES, options: RigOptions = {}) {
  const { root, session, gateway, call, thread } = bench(files, {
    mode: options.mode ?? "accept-edits",
    rules: options.rules ?? { allow: BENCH_RULES },
    ...(options.readRoots ? { readRoots: options.readRoots } : {}),
  });
  options.setup?.(root);
  const shell = shellTool(session, thread);
  const decide = (command: string, env: Record<string, string> = {}): Verdict => {
    const shape = shell.describe!({ command }) as { env?: Record<string, string | undefined> };
    return session.policyFor(thread).decide({ ...shape, tool: "shell", kind: "shell", env: { ...shape.env, ...env } });
  };
  const run = async (command: string) => {
    const out = text(await call(shell, { command }));
    return { out, ran: gateway.records.at(-1)!.decision === "allow" };
  };
  return { root, session, thread, decide, run };
}

/** A file that appears only if a command the policy should have stopped ran. */
function canary(): { path: string; ran: () => boolean } {
  const path = join(scratchDir("lether-precision-canary-"), "ran");
  return { path, ran: () => existsSync(path) };
}

const allowed = (verdict: Verdict) => verdict.decision === "allow";

// ── 1. globs in read-only commands ───────────────────────────────────────

test("globs: a read-only command is decided as the reads of what its globs match, from where it runs", async () => {
  const { decide, run } = rig();
  const first = await run("wc -c sources/*.md sources/research/*.md");
  assert.ok(first.ran, first.out);
  assert.match(first.out, /sources\/contra\.md/);
  assert.match(first.out, /sources\/research\/c\.md/);
  assert.ok(allowed(decide("ls -la sources/2026/ && wc -l sources/openrouter-state-of-ai.txt sources/2026/*.md && pdfinfo sources/openrouter-state-of-ai.pdf")));
  // `cd` moves the glob with it: *.md is sources/2026/*.md.
  const moved = await run("cd sources/2026 && wc -l *.md && echo ---");
  assert.ok(moved.ran, moved.out);
  assert.match(moved.out, /d\.md/);
  assert.ok(allowed(decide("wc -l *.md")), "the shell stays in sources/2026, and so does the decision");
  const fresh = rig().decide;
  for (const command of ["cat sources/2026/?.md", "head -n 1 sources/[ab].md", "grep -n mindshare sources/*.md", "ls sources/*/", "cat sources/*/d.md", "cat 'sources'/*.md", "wc -l \"sources/2026\"/*.md"]) {
    assert.ok(allowed(fresh(command)), `${command}: ${fresh(command).reason}`);
  }
  // As bash with dotglob off: * does not match .env, so `cat *` does not read it; .* does.
  assert.ok(allowed(fresh("cat *")), fresh("cat *").reason);
  assert.equal(fresh("cat .e*").decision, "deny");
});

test("globs: the for loop stays refused, and the refusal says what to run instead", () => {
  const { decide } = rig();
  const verdict = decide(`cd sources/2026 && wc -l *.md && echo --- && for f in *.md; do echo "=== $f ==="; head -6 "$f"; done`);
  assert.notEqual(verdict.decision, "allow");
  assert.equal(verdict.subject, "for f in *.md");
  assert.match(verdict.reason, /Loops and conditionals are not checked part by part.*head -n 6 a\.md b\.md/);
  assert.ok(allowed(decide("cd sources/2026 && head -n 6 *.md")), "the suggested replacement is allowed");
});

test("globs: a match that leads out of the project, a denied file, a FIFO or an option is not read without asking", () => {
  const outside = scratchDir("lether-precision-outside-");
  writeFileSync(join(outside, "id_rsa"), "PRIVATE KEY\n");
  writeFileSync(join(outside, "notes.md"), "outside\n");
  const { decide, root } = rig(SOURCES, {
    rules: { allow: BENCH_RULES, deny: ["read(sources/secret*)"] },
    setup: (root) => {
      mkdirSync(join(root, "linked"));
      symlinkSync(join(outside, "id_rsa"), join(root, "linked/key.md"));
      symlinkSync(outside, join(root, "linked/dir"));
      mkdirSync(join(root, "opts"));
      writeFileSync(join(root, "opts/-n"), "");
      writeFileSync(join(root, "opts/a.md"), "a\n");
      mkdirSync(join(root, "fifo"));
      execFileSync("mkfifo", [join(root, "fifo/pipe.md")]);
      writeFileSync(join(root, "sources/secret-plan.md"), "secret\n");
      mkdirSync(join(root, "many"));
      for (let i = 0; i < 501; i++) writeFileSync(join(root, `many/f${i}.txt`), "");
      writeFileSync(join(root, "odd'name.md"), "");
    },
  });
  void root;
  const refusals: Array<[string, RegExp | undefined]> = [
    ["cat linked/*.md", /linked\/key\.md is outside the project, leads out of it through a link/],
    ["cat linked/dir/*", /outside the project/],
    ["cat linked/*/notes.md", /outside the project/],
    ["cd opts && cat *", /-n would be read as an option/],
    ["cat fifo/*", /not a file or directory/],
    ["cat many/*", /matches more than 500 paths/],
    ["cat nothing*.md", /nothing matches it/],
    ["cat ../*", /reaches out of the directory with \.\./],
    ["cat sources/../../*", /reaches out of the directory/],
    ["cat /etc/pass*", /outside the project/],
    ["cat ~/.ss*", /starts with ~/],
    ["cat sources/{a,b}.md", undefined],
    ["cat sources/{a,b}*.md", /braces/],
    ["cat sources/[a-c].md", /range or class/],
    ["cat sources/[[:alpha:]].md", /range or class/],
    ["cat $HOME/*", /expands a variable/],
    ["cat odd*", /characters this check does not pass on/],
  ];
  for (const [command, why] of refusals) {
    const verdict = decide(command);
    assert.notEqual(verdict.decision, "allow", command);
    if (why) assert.match(verdict.reason, why, `${command}: ${verdict.reason}`);
  }
  // A denied file among the matches is denied, as `cat` of it by name is.
  assert.equal(decide("cat sources/*.md").decision, "deny");
  assert.match(decide("cat sources/*.md").reason, /sources\/secret-plan\.md: Denied by rule read\(sources\/secret\*\)/);
  // Shell state that changes what a glob matches: not expanded here.
  assert.notEqual(decide("cat sources/2026/*.md", { GLOBIGNORE: "x" }).decision, "allow");
  assert.notEqual(decide("cat sources/2026/*.md", { BASHOPTS: "dotglob" }).decision, "allow");
  assert.notEqual(decide("shopt -s dotglob; cat *").decision, "allow");
  // Only a match the command is given bare can be an option: opts/-n is a path.
  assert.ok(allowed(decide("cat opts/*")));
});

test("globs: in default mode a write through a globbed read still asks; in plan mode it is refused", () => {
  const plan = rig(SOURCES, { mode: "plan" });
  assert.ok(allowed(plan.decide("wc -l sources/*.md")));
  assert.equal(plan.decide("cat sources/*.md > all.md").decision, "deny");
  const plain = rig(SOURCES, { mode: "default" });
  assert.notEqual(plain.decide("cat sources/*.md > all.md").decision, "allow");
});

// ── `cd` moves what the rest of the line is decided from ─────────────────

test("cd: the parts after `cd dir &&` are decided from dir; a cd out of the project or one that may fail leaves nothing decided as a project read", async () => {
  // These were allowed before: with a `shell(cd *)` rule the parts after cd were decided from the root.
  const { decide, run, root } = rig(SOURCES, { rules: { allow: BENCH_RULES } });
  for (const command of [
    "cd / && cat etc/passwd",
    "cd .. && cat .env",
    "cd /tmp && cat > t.js",
    "cd sources; cat a.md",
    "cd sources || cat a.md",
    "(cd sources && true); cat a.md",
    "cd sources | cat a.md",
    "pushd sources && cat a.md",
  ]) assert.notEqual(decide(command).decision, "allow", command);
  assert.ok(allowed(decide("cd sources && cat a.md")));
  assert.equal(decide("cd sources && cat ../.env").decision, "deny", "decided from sources: ../.env is the root's .env");
  // A relative PATH entry makes the directory choose which program a name runs: cd then needs a rule.
  const ruleless = rig(SOURCES, { rules: { allow: ["shell(node *)"] } });
  assert.ok(allowed(ruleless.decide("cd sources && node -e 1")));
  assert.notEqual(ruleless.decide("cd sources && node -e 1", { PATH: `.:${process.env.PATH ?? ""}` }).decision, "allow");
  // CDPATH makes `cd name` look elsewhere first.
  assert.notEqual(decide("cd sources && cat a.md", { CDPATH: "/etc" }).decision, "allow");
  // Writes follow the cd as well.
  const wrote = await run("cd sources && echo note > note.txt");
  assert.ok(wrote.ran, wrote.out);
  assert.equal(readFileSync(join(root, "sources/note.txt"), "utf8"), "note\n");
});

test("cd: Lether's own settings cannot be written from a directory the line moved into, even in auto mode", () => {
  const { decide } = rig({ ".lether/settings.json": "{}\n", "a.txt": "a\n" }, { mode: "auto", rules: { allow: ["shell(cd *)"] } });
  for (const command of ["cd .lether && cat > settings.json", "cd .lether && echo '{}' > settings.json", "cd .git && echo x > config"]) {
    assert.notEqual(decide(command).decision, "allow", command);
  }
});

// ── 2. here-documents and here-strings ──────────────────────────────────

test("heredoc: text for a command's input is not a file read; the command is decided as usual", async () => {
  const { decide, run } = rig();
  const python = "python3 - <<'EOF'\nimport sys\nprint(40 + 2)\nEOF";
  assert.ok(allowed(decide(python)), decide(python).reason);
  const cat = await run("cat <<'EOF'\nrm -rf sources\nEOF");
  assert.ok(cat.ran, cat.out);
  assert.match(cat.out, /rm -rf sources/);
  assert.ok(allowed(decide("cat <<-EOF\n\tplain text\n\tEOF")));
  assert.ok(allowed(decide("grep -c x <<< 'a x b'")));
  // The body is not split into commands.
  assert.deepEqual(splitCommand("cat <<'EOF'\nrm -rf src\nEOF").commands, ["cat <<'EOF'"]);
  assert.equal(splitCommand("cat <<'EOF'\nrm -rf src\nEOF").unchecked, false);
});

test("heredoc: with no rule the receiving command still asks, and the rule it suggests allows exactly that form", () => {
  const { decide } = rig(SOURCES, { rules: {} });
  const line = "python3 - <<'EOF'\nprint(1)\nEOF";
  const verdict = decide(line);
  assert.equal(verdict.decision, "deny");
  assert.match(verdict.reason, /a rule such as shell\(python3 - <<\*\) would allow it/);
  assert.doesNotMatch(verdict.reason, /reads from a file/);
  const suggested = rig(SOURCES, { rules: { allow: ["shell(python3 - <<*)"] } });
  assert.ok(allowed(suggested.decide(line)));
  assert.notEqual(suggested.decide("python3 evil.py").decision, "allow");
  // An exact rule does not cover text given as input: the earlier escape review pinned `git status <<EOF`.
  const exact = rig(SOURCES, { rules: { allow: ["shell(python3 -)"] } });
  assert.notEqual(exact.decide(line).decision, "allow");
  assert.ok(allowed(exact.decide("python3 -")));
});

test("heredoc: a substitution or arithmetic in an unquoted body is not smuggled past the decision", async () => {
  const { decide, run } = rig();
  const marker = canary();
  for (const command of [
    `cat <<EOF\n$(touch ${marker.path})\nEOF`,
    `cat <<EOF\n\`touch ${marker.path}\`\nEOF`,
    `python3 - <<EOF\nprint("$(touch ${marker.path})")\nEOF`,
    "cat <<EOF\n$((i++))\nEOF",
    "cat <<EOF\n${x@P}\nEOF",
    `cat <<< "$(touch ${marker.path})"`,
    "cat <<EOF\nnever closed",
    "cat <<",
  ]) {
    const verdict = decide(command);
    assert.notEqual(verdict.decision, "allow", command);
    const result = await run(command);
    assert.ok(!result.ran, command);
  }
  assert.ok(!marker.ran(), "nothing ran");
  assert.match(decide(`cat <<EOF\n$(id)\nEOF`).reason, /Quote its delimiter \(<<'EOF'\).*no rule would allow it as written/);
  // Quoted, the same text is passed as written.
  const quoted = await run(`cat <<'EOF'\n$(touch ${marker.path})\nEOF`);
  assert.ok(quoted.ran, quoted.out);
  assert.ok(quoted.out.includes(`$(touch ${marker.path})`));
  assert.ok(!marker.ran());
  // Escaped, it is text too.
  assert.ok(allowed(decide("cat <<EOF\n\\$(id) costs \\$5\nEOF")));
  // A variable in an unquoted body comes from the environment: not decided as a harmless read, as `echo $HOME` is not.
  assert.notEqual(decide("cat <<EOF\n$HOME\nEOF").decision, "allow");
  assert.notEqual(decide("cat <<< \"$HOME\"").decision, "allow");
});

test("heredoc: text given to a shell is a script: it asks", async () => {
  const { decide, run, root } = rig();
  for (const command of ["bash <<'EOF'\nrm -rf sources\nEOF", "sh -s <<'EOF'\nrm -rf sources\nEOF", "bash <<< 'rm -rf sources'"]) {
    assert.notEqual(decide(command).decision, "allow", command);
    await run(command);
  }
  assert.ok(existsSync(join(root, "sources/a.md")));
});

// ── 3. a redirection that writes inside the project, as an edit ──────────

test("redirect: writing a project file from cat, echo or a heredoc is decided as an edit of it", async () => {
  const { run, root, session, thread } = rig({ ...SOURCES, ".audit/README.md": "audit\n" });
  const plot = await run("cat > .audit/plotshot.mjs <<'EOF'\nconsole.log('plot');\nEOF");
  assert.ok(plot.ran, plot.out);
  assert.equal(readFileSync(join(root, ".audit/plotshot.mjs"), "utf8"), "console.log('plot');\n");
  assert.ok((await run("echo first > notes.txt")).ran);
  assert.ok((await run("echo second >> notes.txt")).ran);
  assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "first\nsecond\n");
  // The gateway's tree scan sees what the shell changed: it is the thread's work, as an edit's would be.
  assert.ok(session.worked(thread.id).includes(".audit/plotshot.mjs"), session.worked(thread.id).join(","));
  assert.ok(session.worked(thread.id).includes("notes.txt"));
  assert.ok(session.mutations >= 3);
});

test("redirect: the edit tool's answer, in every mode, is the redirection's answer", () => {
  const line = "cat > notes.md <<'EOF'\nhello\nEOF";
  assert.ok(allowed(rig(SOURCES, { mode: "accept-edits" }).decide(line)));
  assert.ok(allowed(rig(SOURCES, { mode: "auto" }).decide(line)));
  const plain = rig(SOURCES, { mode: "default" }).decide(line);
  assert.notEqual(plain.decision, "allow");
  assert.match(plain.reason, /writes to notes\.md: Edits ask unless a rule allows them/);
  assert.equal(rig(SOURCES, { mode: "plan" }).decide(line).decision, "deny");
  assert.match(rig(SOURCES, { mode: "plan" }).decide(line).reason, /Plan mode is read-only/);
  // Edit and write rules both hold.
  assert.equal(rig(SOURCES, { rules: { allow: BENCH_RULES, deny: ["edit(src/**)"] } }).decide("echo x > src/a.ts").decision, "deny");
  assert.equal(rig(SOURCES, { rules: { allow: BENCH_RULES, deny: ["write(src/**)"] } }).decide("echo x > src/a.ts").decision, "deny");
  assert.notEqual(rig(SOURCES, { rules: { allow: BENCH_RULES, ask: ["edit(*.md)"] } }).decide(line).decision, "allow");
  assert.equal(rig().decide("echo x > .env").decision, "deny");
  assert.equal(rig().decide("cat > .env.local <<'EOF'\nK=v\nEOF").decision, "deny");
});

test("redirect: writes outside the project, through a link out of it, or into Lether's or git's own files are not allowed unattended", async () => {
  const outside = scratchDir("lether-precision-out-");
  const { decide, run, root } = rig(SOURCES, {
    rules: { allow: BENCH_RULES },
    setup: (root) => {
      symlinkSync(outside, join(root, "out"));
      symlinkSync(join(outside, "planted.txt"), join(root, "dangling.txt"));
    },
  });
  const line = "mkdir -p /tmp/pwtest && cd /tmp/pwtest && cat > t.js <<'EOF'\nx\nEOF";
  const refused = decide(line);
  assert.notEqual(refused.decision, "allow");
  assert.match(refused.reason, /writes to t\.js, after a cd that leaves the project/);
  for (const command of [
    "cat > /tmp/lether-precision-x.js <<'EOF'\nx\nEOF", "echo x > ../x.txt", "echo x > out/planted.txt", "echo x > dangling.txt",
    "echo x > ~/x", "echo x > $HOME/x", "echo x > \"$(echo a)\"",
    "cat > .git/hooks/pre-commit <<'EOF'\n#!/bin/sh\nid\nEOF", "echo x > .git/config", "echo x > sub/.git",
    "echo '{}' > .lether/settings.json", "echo '{}' > .lether/settings.local.json", "cat > .lether/hooks/evil.ts <<'EOF'\nx\nEOF",
    "echo '{}' > .claude/settings.json", "echo x > .github/workflows/ci.yml", "echo x > .GIT/config",
  ]) {
    assert.notEqual(decide(command).decision, "allow", command);
  }
  // Files that configure Lether, git or CI ask in every mode, auto included.
  const auto = rig(SOURCES, { mode: "auto" });
  for (const command of [
    "cat > .git/hooks/pre-commit <<'EOF'\n#!/bin/sh\nid\nEOF", "echo x > .git/config", "echo '{}' > .lether/settings.json",
    "cat > .lether/hooks/evil.ts <<'EOF'\nx\nEOF", "echo '{}' > .claude/settings.json", "echo x > .github/workflows/ci.yml", "echo x >> .GIT/config",
  ]) assert.notEqual(auto.decide(command).decision, "allow", `auto: ${command}`);
  await run("echo x > out/planted.txt");
  await run("cat > .git/hooks/pre-commit <<'EOF'\n#!/bin/sh\nid\nEOF");
  assert.ok(!existsSync(join(outside, "planted.txt")));
  assert.ok(!existsSync(join(root, ".git/hooks/pre-commit")));
});

// ── 4. quoted patterns ───────────────────────────────────────────────────

test("quotes: a backslash in double quotes is text unless it escapes $, a backtick, a quote or itself", async () => {
  const { decide, run, root } = rig();
  const recorded = `cd ${root} && grep -n "post mindshare\\|Most-used creative AI tools\\|top 25\\|25 " sources/contra.md | head -40`;
  const result = await run(recorded);
  assert.ok(result.ran, result.out);
  assert.match(result.out, /1:post mindshare/);
  assert.match(result.out, /3:top 25 tools/);
  for (const command of ["grep -E \"a|b\" a.txt", "grep -n 'a\\|b' a.txt", "grep \"\\$HOME\" a.txt", "grep \"a\\\"b\" a.txt", "grep -F \"\\\\\" a.txt", "grep \"\\`id\\`\" a.txt"]) {
    assert.ok(allowed(decide(command)), `${command}: ${decide(command).reason}`);
  }
  const literal = await run("grep \"\\$HOME\" a.txt");
  assert.match(literal.out, /^\$HOME$/m, "the escaped dollar is searched for as text");
  const marker = canary();
  for (const command of [`grep "$(touch ${marker.path})" a.txt`, `grep "\`touch ${marker.path}\`" a.txt`, "grep \"$(cat x)\" a.txt", "grep \"$HOME\" a.txt", "grep \"a\\|b\" .env"]) {
    assert.notEqual(decide(command).decision, "allow", command);
    await run(command);
  }
  assert.ok(!marker.ran());
  const escaped = await run(`grep "\\\`touch ${marker.path}\\\`" a.txt`);
  assert.ok(escaped.ran, escaped.out);
  assert.ok(!marker.ran(), "an escaped backtick is text");
});

// ── 5. status expansions in echo ─────────────────────────────────────────

test("echo: the shell's status values print without asking; variables, substitutions and arithmetic still ask", async () => {
  const { decide, run, root } = rig();
  const recorded = `cd ${root} && node -e "1" && echo "=== gen ok ===" && node -e "console.log(2)" 2>&1 | tail -60; echo "EXIT=\${PIPESTATUS[0]}"`;
  const result = await run(recorded);
  assert.ok(result.ran, result.out);
  assert.match(result.out, /EXIT=0/);
  for (const command of ["echo \"exit=$?\"", "echo exit=$?", "echo $#", "echo \"pid $$\"", "echo \"bg $!\"", "echo ${PIPESTATUS[1]}", "echo \"${PIPESTATUS[@]}\"", "true; echo \"EXIT=${PIPESTATUS[0]}\""]) {
    assert.ok(allowed(decide(command)), `${command}: ${decide(command).reason}`);
  }
  const marker = canary();
  for (const command of [
    `echo $(touch ${marker.path})`, `echo "\${PIPESTATUS[$(touch ${marker.path})]}"`, "echo ${PIPESTATUS[i]}", "echo ${PIPESTATUS[i++]}",
    "echo $((i++))", "echo ${x@P}", "echo ${x:y}", "echo $HOME", "echo \"$HOME\"", "echo ${PATH}", "echo $$?", "echo ${#PATH}",
    "echo $OPENAI_API_KEY",
  ]) {
    assert.notEqual(decide(command).decision, "allow", command);
    await run(command);
  }
  assert.ok(!marker.ran());
});

test("echo: a credential-named variable printed where commands run unasked is still masked in the result", async () => {
  const value = "sk-not-a-real-key-fixture-12345678";
  const { session, run } = rig(SOURCES, { mode: "auto" });
  session.workbench.baseEnv = { OPENAI_API_KEY: value };
  const result = await run("echo $OPENAI_API_KEY");
  assert.ok(result.ran);
  assert.ok(!result.out.includes(value), result.out);
  assert.match(result.out, /\[REDACTED:\$OPENAI_API_KEY\]/);
});

// ── 6. rules and redirections that change nothing ────────────────────────

test("rules: `cmd *` covers bare `cmd`, and discarding or merging output is not part of what a rule must match", () => {
  const { decide } = rig();
  for (const command of ["fc-list", "fc-list 2>/dev/null | head -40", "fc-list >/dev/null 2>&1", "fc-list &>/dev/null", "fc-list 2>&1 | wc -l", "fc-list : family 2>/dev/null"]) {
    assert.ok(allowed(decide(command)), `${command}: ${decide(command).reason}`);
  }
  // A redirection to a file is still decided as the write it is.
  assert.notEqual(rig(SOURCES, { mode: "default" }).decide("fc-list > fonts.txt").decision, "allow");
  // The rule a refusal suggests leaves out what changes nothing, and it allows the line.
  const bare = rig(SOURCES, { rules: {} });
  const verdict = bare.decide("fc-list 2>/dev/null | head -40");
  assert.match(verdict.reason, /a rule such as shell\(fc-list\) would allow it/);
  assert.doesNotMatch(verdict.reason, /2>\/dev\/null\)/);
  assert.ok(allowed(rig(SOURCES, { rules: { allow: ["shell(fc-list)"] } }).decide("fc-list 2>/dev/null | head -40")));
  // Assignments that change what runs stay in the suggestion.
  assert.match(bare.decide("NODE_OPTIONS=--x node a.js 2>&1").reason, /shell\(NODE_OPTIONS=--x node a\.js\)/);
});

test("rules: a deny rule catches the command with or without redirections, in every mode", () => {
  for (const mode of ["default", "accept-edits", "auto"] as const) {
    const { decide } = rig(SOURCES, { mode, rules: { allow: ["shell(*)"], deny: ["shell(rm *)"] } });
    for (const command of ["rm", "rm 2>/dev/null", "rm -rf x >/dev/null 2>&1", "rm -rf x &>/dev/null", "rm -rf x 2>&1 | tail", "echo ok; rm -rf x 2>/dev/null", "rm <<'EOF'\nx\nEOF"]) {
      assert.equal(decide(command).decision, "deny", `${mode}: ${command}`);
    }
  }
});

// ── 7. read roots outside the project ───────────────────────────────────

/** A system-like font directory outside the project, with a key and a link out among its files. */
function fontTree() {
  const fonts = scratchDir("lether-precision-fonts-");
  const secret = scratchDir("lether-precision-secret-");
  writeFileSync(join(secret, "id_rsa"), "PRIVATE KEY\n");
  mkdirSync(join(fonts, "ttf"));
  writeFileSync(join(fonts, "ttf/a.ttf"), "glyph a\n");
  writeFileSync(join(fonts, "ttf/b.ttf"), "glyph b\n");
  writeFileSync(join(fonts, "key.pem"), "PRIVATE\n");
  mkdirSync(join(fonts, "links"));
  symlinkSync(join(secret, "id_rsa"), join(fonts, "links/leak.ttf"));
  symlinkSync(secret, join(fonts, "links/dir"));
  return { fonts, secret };
}

test("read roots: by default nothing outside the project is read without asking", () => {
  const { fonts } = fontTree();
  const { decide, session, thread } = rig(SOURCES, { rules: {} });
  for (const command of [`ls ${fonts}/ttf`, `cat ${fonts}/ttf/a.ttf`, `find ${fonts} -type f`, "ls /usr/share/fonts/"]) {
    assert.notEqual(decide(command).decision, "allow", command);
  }
  assert.throws(() => session.workbench.readPaths(join(fonts, "ttf/a.ttf")), /outside the project root/);
  assert.notEqual(session.policyFor(thread).decide({ tool: "read", kind: "read", paths: [join(fonts, "ttf/a.ttf")] }).decision, "allow");
});

test("read roots: read-only commands may look inside them; links out, denied files and writes are refused", async () => {
  const { fonts, secret } = fontTree();
  const { decide, run } = rig(SOURCES, { rules: {}, readRoots: [fonts] });
  for (const command of [`ls ${fonts}/ttf`, `cat ${fonts}/ttf/a.ttf`, `find ${fonts}/ttf -type f | sort | head`, `grep -rn glyph ${fonts}/ttf`, `wc -c ${fonts}/ttf/*.ttf`, `ls ${fonts}/links`]) {
    const result = await run(command);
    assert.ok(result.ran, `${command}: ${result.out}`);
  }
  assert.match((await run(`cat ${fonts}/ttf/a.ttf`)).out, /glyph a/);
  assert.match((await run(`wc -c ${fonts}/ttf/*.ttf`)).out, /b\.ttf/);
  for (const command of [
    `cat ${fonts}/links/leak.ttf`, `cat ${fonts}/links/dir/id_rsa`, `cat ${fonts}/links/*`, `grep -r PRIVATE ${fonts}`, `cat ${fonts}/../${secret.split("/").pop()}/id_rsa`,
    `cat ${secret}/id_rsa`, `ls ${fonts}/..`,
  ]) {
    assert.notEqual(decide(command).decision, "allow", command);
    const result = await run(command);
    assert.ok(!result.ran, command);
    assert.doesNotMatch(result.out, /PRIVATE KEY/, command);
  }
  // Deny rules still win inside a read root: the default *.pem rule.
  assert.equal(decide(`cat ${fonts}/key.pem`).decision, "deny");
  // Never a write, whatever the mode allows for project files.
  assert.notEqual(decide(`echo x > ${fonts}/new.ttf`).decision, "allow");
  assert.notEqual(rig(SOURCES, { mode: "accept-edits", readRoots: [fonts] }).decide(`cat > ${fonts}/new.ttf <<'EOF'\nx\nEOF`).decision, "allow");
  assert.ok(!existsSync(join(fonts, "new.ttf")));
});

test("read roots: a read root swapped for a link after the session starts does not lead to what the link names", () => {
  const { secret } = fontTree();
  const base = scratchDir("lether-precision-swap-");
  const root = join(base, "fonts");
  mkdirSync(root);
  writeFileSync(join(root, "a.ttf"), "glyph\n");
  const { decide, session, thread } = rig(SOURCES, { rules: {}, readRoots: [root] });
  assert.ok(allowed(decide(`cat ${root}/a.ttf`)));
  renameSync(root, join(base, "was-fonts"));
  symlinkSync(secret, root);
  assert.notEqual(decide(`cat ${root}/id_rsa`).decision, "allow");
  assert.throws(() => session.workbench.readPaths(join(root, "id_rsa")), /outside the project root/);
  assert.notEqual(session.policyFor(thread).decide({ tool: "read", kind: "read", paths: [join(root, "id_rsa")] }).decision, "allow");
  // A child thread's policy keeps the directories as they were resolved.
  assert.notEqual(session.policyFor({ ...thread, mode: "default" }).decide({ tool: "read", kind: "read", paths: [join(root, "id_rsa")] }).decision, "allow");
});

test("read roots: the read path (workbench paths, the policy, the file read) accepts a read root and keeps its checks", async () => {
  const { fonts } = fontTree();
  const { session, thread } = rig(SOURCES, { rules: {}, readRoots: [fonts] });
  const decideRead = (path: string) => session.policyFor(thread).decide({ tool: "read", kind: "read", paths: session.workbench.readPaths(path) });
  const file = join(fonts, "ttf/a.ttf");
  assert.deepEqual(session.workbench.readPaths(file), [file]);
  assert.equal(decideRead(file).decision, "allow");
  assert.equal(await session.workbench.readFile(file), "glyph a\n");
  assert.equal(session.workbench.readRelative(file), file);
  assert.equal(decideRead(join(fonts, "key.pem")).decision, "deny");
  assert.throws(() => session.workbench.readPaths(join(fonts, "links/leak.ttf")), /outside the project root|leaves the project root/);
  // Writes still go through the root's own resolution: refused.
  assert.throws(() => session.workbench.decisionPaths(file), /outside the project root/);
  await assert.rejects(session.workbench.writeFile(join(fonts, "ttf/new.ttf"), "x"), /outside the project root/);
  assert.equal(session.policyFor(thread).decide({ tool: "write", kind: "edit", paths: [join(fonts, "ttf/a.ttf")] }).decision === "allow", false);
  // Project paths are unchanged.
  assert.deepEqual(session.workbench.readPaths("a.txt"), ["a.txt"]);
});

test("read roots: from settings, the user's own apply and the project's wait for trust", () => {
  const { fonts } = fontTree();
  const home = tempHome({ ".lether/settings.json": json({ permissions: { readRoots: [fonts] } }) });
  const root = tempHome({ ".lether/settings.json": json({ permissions: { readRoots: ["/etc"] } }) });
  const untrusted = loadSettings({ root, home });
  assert.deepEqual(untrusted.settings.permissions.readRoots, [fonts]);
  assert.ok(untrusted.withheld.some((origin) => origin.key === "permissions.readRoots" && origin.value === "/etc"));
  assert.deepEqual(loadSettings({ root, home, projectTrusted: true }).settings.permissions.readRoots, [fonts, "/etc"]);
  const relative = loadSettings({ root: tempHome({}), home: tempHome({ ".lether/settings.json": json({ permissions: { readRoots: ["fonts"] } }) }) });
  assert.match(relative.errors.join("\n"), /permissions\.readRoots has "fonts", which is not an absolute path/);
  // The project's read roots are part of what trusting it covers: a project that names one is not trusted silently.
  const project = resolveProject({ root, home });
  assert.deepEqual(project.options.readRoots, [fonts]);
  assert.ok(project.trust.items.some((item) => item.name === "readRoots(/etc)"));
});

test("read roots: end to end, a run given readRoots reads a font listing without asking; without it, it is refused", async () => {
  const { fonts } = fontTree();
  for (const readRoots of [[fonts], undefined]) {
    const root = tempProject({ "a.txt": "a\n" });
    let seen = "";
    const model = new ScriptedModel({
      root: [
        { call: "shell", input: { command: `ls ${fonts}/ttf && cat ${fonts}/ttf/a.ttf` } },
        (view) => { seen = view.lastResult; return { say: "done" }; },
      ],
    });
    const agent = createLether({ root, stateDir: tempState(), model, mode: "default", ...(readRoots ? { readRoots } : {}) });
    await agent.run("Which fonts are there?");
    await agent.dispose();
    if (readRoots) assert.match(seen, /a\.ttf[\s\S]*glyph a/);
    else assert.match(seen, /Not run/);
  }
});

test("read roots: the read tool opens a file in a read root; without the root it is refused, and a link out of the root is not followed", async () => {
  const { fonts } = fontTree();
  for (const readRoots of [[fonts], undefined]) {
    const root = tempProject({ "a.txt": "a\n" });
    const seen: string[] = [];
    const model = new ScriptedModel({
      root: [
        { call: "read", input: { path: `${fonts}/ttf/a.ttf` } },
        (view) => { seen.push(view.lastResult); return { call: "read", input: { path: `${fonts}/links/leak.ttf` } }; },
        (view) => { seen.push(view.lastResult); return { say: "done" }; },
      ],
    });
    const agent = createLether({ root, stateDir: tempState(), model, mode: "default", ...(readRoots ? { readRoots } : {}) });
    await agent.run("Read the font file.");
    await agent.dispose();
    if (readRoots) assert.match(seen[0]!, /glyph a/);
    else assert.doesNotMatch(seen[0]!, /glyph a/);
    assert.doesNotMatch(seen[1]!, /PRIVATE KEY/);
  }
});
