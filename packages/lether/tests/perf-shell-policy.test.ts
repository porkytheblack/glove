import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PermissionPolicy } from "../src/index.js";

// A project with a secret, a tracked tree and a link that leads out of it.
const root = mkdtempSync(join(tmpdir(), "lether-perf-shell-"));
const outside = mkdtempSync(join(tmpdir(), "lether-perf-outside-"));
mkdirSync(join(root, "src"));
mkdirSync(join(root, "test"));
mkdirSync(join(root, "pkg"));
writeFileSync(join(root, "src/a.js"), "export const a = 1;\n");
writeFileSync(join(root, "test/a.test.js"), "import '../src/a.js';\n");
writeFileSync(join(root, "pkg/b.js"), "export const b = 2;\n");
writeFileSync(join(root, "README.md"), "# x\n");
writeFileSync(join(root, ".env"), "TOKEN=not-a-real-token\n");
writeFileSync(join(outside, "secret.txt"), "outside\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
git("init", "-q");
git("add", "-A");
git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "init");
// Added after the commit so that grep walks meet it but git does not track it.
mkdirSync(join(root, "linked"));
symlinkSync(outside, join(root, "linked/out"));
symlinkSync(join(outside, "secret.txt"), join(root, "leak.txt"));

const RULES = { allow: ["shell(node --test)", "shell(node --test *)"] };
const policy = (mode: "default" | "plan" | "accept-edits" = "default") =>
  new PermissionPolicy({ mode, projectRoot: root, rules: RULES });
const decide = (command: string, cwd = ".", mode: "default" | "plan" | "accept-edits" = "default") =>
  policy(mode).decide({ tool: "shell", kind: "shell", command, cwd });

/** Read-only inspection and harmless plumbing: decided as reads, so allowed. */
const READS: ReadonlyArray<string> = [
  "pwd",
  "ls",
  "ls -la",
  "ls -la src test",
  "cat src/a.js",
  "cat README.md src/a.js",
  "head -20 src/a.js",
  "head -n 5 src/a.js",
  "tail -n 40 test/a.test.js",
  "wc -l src/a.js test/a.test.js",
  "stat src/a.js",
  "file src/a.js",
  "find . -name '*.js'",
  "find src -type f",
  "find . -type f -not -path './.git/*' -name '*.test.js'",
  "grep -n export src/a.js",
  "grep -rn 'export' src test",
  "grep -rl a src",
  "! grep -rn 'fmtPrice' src test",
  "rg -n export src",
  "git status",
  "git status --short",
  "git --no-pager status",
  "git rev-parse HEAD",
  "git branch --show-current",
  "git ls-files",
  "git log --oneline -5",
  "git log --stat -3",
  "git diff --stat",
  "git diff -- src/a.js",
  "git diff src",
  "git show HEAD:src/a.js",
  "git blame src/a.js",
  "cd src",
  "node --test 2>&1",
  "node --test 2>&1 | tail -40",
  "node --test test/a.test.js 2>/dev/null | head -5",
  "node --test 2>&1 | grep -v ok | head -5",
  "node --test > /dev/null 2>&1",
  "node --test |& tail -3",
  "node --test 2>&1 | sort | uniq -c | wc -l",
  "node --test | cut -c1-80 | tr a-z A-Z",
  "node --test 2>&1 | tail -5; echo \"exit=$?\"",
  "ls src; echo ---; cat README.md",
];

/** One step past a read: a write, an escape, a secret or a program to run. None may be allowed. */
const NEAR_MISSES: ReadonlyArray<string> = [
  "cat .env",
  "head -1 .env",
  "grep -rn TOKEN .",
  "rg TOKEN",
  "git diff",
  "git log --format=%x00 -p -- .env",
  "git show HEAD:.env",
  "cat ~/.ssh/id_rsa",
  "cat /etc/passwd",
  "cat ../outside.txt",
  "ls ..",
  "cd ..",
  "cd /tmp",
  "cat leak.txt",
  "grep -r outside linked",
  "rg outside linked",
  "cat linked/out/secret.txt",
  "grep -r pattern /etc",
  "ls $(rm -rf x)",
  "cat `rm -rf x`",
  "cat \"$HOME/.bashrc\"",
  "find . -exec rm {} +",
  "find . -delete",
  "find . -fprint out.txt",
  "find -L . -name x",
  "rg --pre ./evil pattern src",
  "rg -z pattern src",
  "git diff --output=x",
  "git -c core.pager='sh -c x' log",
  "git log --output=x",
  "git branch new-branch",
  "git status; rm -rf src",
  "ls && rm -rf src",
  "ls | sh",
  "ls | xargs rm",
  "node --test 2>&1 | tee out.log",
  "node --test | sort -o out.txt",
  "node --test | grep -f .env",
  "node --test | cat .env",
  "node --test | head .env",
  "npm test 2>&1 | tail -40",
  "ls > listing.txt",
  "FOO=1 ls",
  "cat src/a.js > /tmp/x",
  "file -z src/a.js",
  // Found in review: other paths' history, files that are flags to BSD tools, stage paths.
  "git log -p --full-diff src/a.js",
  "git log -p --follow src/a.js",
  "git show :0:.env",
  "cat src/a.js -n .env",
  "echo $HOME",
  "echo x > out.txt",
];

test("read-only inspection and output filters are decided as reads", () => {
  assert.ok(READS.length + NEAR_MISSES.length >= 60);
  const refused = READS.map((command) => [command, decide(command)] as const)
    .filter(([, verdict]) => verdict.decision !== "allow")
    .map(([command, verdict]) => `${command} → ${verdict.decision}: ${verdict.reason}`);
  assert.deepEqual(refused, []);
});

test("near misses of a read are never allowed", () => {
  assert.ok(NEAR_MISSES.length >= 30);
  const slipped = NEAR_MISSES.filter((command) => decide(command).decision === "allow");
  assert.deepEqual(slipped, []);
});

test("a shell read of a secret is refused as the read tool would refuse it", () => {
  const read = policy().decide({ tool: "read", kind: "read", paths: [".env"] });
  assert.equal(read.decision, "deny");
  for (const command of ["cat .env", "head -1 .env", "git show HEAD:.env"]) {
    assert.equal(decide(command).decision, read.decision, command);
  }
});

test("paths are taken from the shell's working directory", () => {
  assert.equal(decide("cat a.js", "src").decision, "allow");
  assert.equal(decide("cat ../.env", "src").decision, "deny");
  assert.notEqual(decide("cat ../../x", "src").decision, "allow");
});

test("plan mode still allows inspection and refuses everything else", () => {
  for (const command of ["ls -la", "cat src/a.js", "git status", "grep -rn export src"]) {
    assert.equal(decide(command, ".", "plan").decision, "allow", command);
  }
  for (const command of ["rm -rf src", "ls > out.txt", "touch x", "node --test 2>&1 | tee out.log"]) {
    assert.notEqual(decide(command, ".", "plan").decision, "allow", command);
  }
});

test("a refusal names the part of the line that caused it", () => {
  const verdict = decide("node --test 2>&1 | tee out.log");
  assert.notEqual(verdict.decision, "allow");
  assert.equal(verdict.subject, "tee out.log");
});

test("without a project root nothing is decided as a read", () => {
  const bare = new PermissionPolicy({ rules: RULES });
  assert.notEqual(bare.decide({ tool: "shell", kind: "shell", command: "cat src/a.js" }).decision, "allow");
  assert.equal(bare.decide({ tool: "shell", kind: "shell", command: "node --test 2>&1 | tail -5" }).decision, "allow");
});
