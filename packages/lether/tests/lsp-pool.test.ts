import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { columnToUtf16, createLspPool, fromUri, resolveServer, toUri, utf16ToColumn } from "../src/lsp/index.js";
import { tempProject, scratchDir } from "./helpers.js";
import { alive, fakeServers, logLines, until } from "./lsp-helpers.js";

function logFile(): string {
  return join(scratchDir("lether-lsp-log-"), "log");
}

test("positions convert between code-point columns and UTF-16 units; URIs round-trip", () => {
  const line = "a😀é b";
  assert.equal(columnToUtf16(line, 1), 0);
  assert.equal(columnToUtf16(line, 3), 3, "the emoji is one column and two units");
  assert.equal(columnToUtf16(line, 5), 5);
  assert.equal(columnToUtf16(line, 99), line.length, "past the end clamps");
  for (let column = 1; column <= 6; column++) assert.equal(utf16ToColumn(line, columnToUtf16(line, column)), column);
  const path = "/tmp/dir with space/naïve 😀.ts";
  assert.equal(toUri(path), "file:///tmp/dir%20with%20space/na%C3%AFve%20%F0%9F%98%80.ts");
  assert.equal(fromUri(toUri(path)), path);
  assert.equal(fromUri("untitled:x"), undefined);
});

test("the pool starts a server on first use, syncs from disk and reads published diagnostics", async () => {
  const log = logFile();
  const root = tempProject({ "naïve dir/a.fk": "ok\n😀 ERROR(bad thing) and WARN(meh)\n", "notes.txt": "x" }, { git: false });
  const pool = createLspPool({ root, servers: fakeServers({ FAKE_LSP_LOG: log }) });
  try {
    assert.equal(pool.supports("notes.txt"), false);
    assert.equal(pool.supports("naïve dir/a.fk"), true);
    assert.deepEqual(logLines(log), [], "supports() starts nothing");
    assert.equal(pool.status()[0]!.state, "stopped");

    const first = await pool.diagnostics(["naïve dir/a.fk", "notes.txt"]);
    assert.deepEqual(first, [
      { path: "naïve dir/a.fk", line: 2, column: 3, severity: "error", message: "bad thing", source: "fake", code: "E1" },
      { path: "naïve dir/a.fk", line: 2, column: 24, severity: "warning", message: "meh", source: "fake", code: "2" },
    ]);
    assert.equal(pool.status()[0]!.state, "ready");

    // Unchanged on disk: answered from what was published, nothing sent.
    await pool.diagnostics(["naïve dir/a.fk"]);
    writeFileSync(join(root, "naïve dir/a.fk"), "fixed\n");
    assert.deepEqual(await pool.diagnostics(["naïve dir/a.fk"]), []);
    assert.deepEqual(logLines(log), ["initialize", "initialized", "textDocument/didOpen v1", "textDocument/didChange v2"]);
    await assert.rejects(pool.diagnostics(["../outside.fk"]), /outside the project root/);
  } finally {
    await pool.dispose();
  }
});

test("definition, references and hover convert positions with multi-byte text before them", async () => {
  const root = tempProject({
    "lib.fk": "// 😀😀 def total here\n",
    "main.fk": "é😀 total + total\n",
  }, { git: false });
  const pool = createLspPool({ root, servers: fakeServers() });
  try {
    // Open lib.fk so the server knows it.
    await pool.diagnostics(["lib.fk"]);
    const definition = await pool.definition({ path: "main.fk", line: 1, column: 5 });
    assert.deepEqual(definition, [{ path: "lib.fk", line: 1, column: 11, endLine: 1, endColumn: 16, preview: "// 😀😀 def total here" }]);
    const references = await pool.references({ path: "main.fk", line: 1, column: 4 });
    assert.deepEqual(references.map((entry) => `${entry.path}:${entry.line}:${entry.column}`).sort(), ["lib.fk:1:11", "main.fk:1:12", "main.fk:1:4"]);
    assert.equal(await pool.hover({ path: "main.fk", line: 1, column: 13 }), "word: total");
    assert.equal(await pool.hover({ path: "main.fk", line: 1, column: 11 }), undefined, "a space has no word");
    await assert.rejects(pool.hover({ path: "main.fk", line: 7, column: 1 }), /has 2 lines; there is no line 7/);
  } finally {
    await pool.dispose();
  }
});

test("pull diagnostics are used when the server offers them; unversioned pushes settle", async () => {
  const pullLog = logFile();
  const root = tempProject({ "a.fk": "ERROR(pulled)\n" }, { git: false });
  const pull = createLspPool({ root, servers: fakeServers({ FAKE_LSP_PULL: "1", FAKE_LSP_LOG: pullLog }) });
  try {
    assert.deepEqual((await pull.diagnostics(["a.fk"])).map((entry) => entry.message), ["pulled"]);
    assert.ok(logLines(pullLog).includes("textDocument/diagnostic"));
  } finally {
    await pull.dispose();
  }
  const push = createLspPool({ root, servers: fakeServers({ FAKE_LSP_NO_VERSION: "1", FAKE_LSP_DELAY: "50" }), settleMs: 100 });
  try {
    assert.deepEqual((await push.diagnostics(["a.fk"])).map((entry) => entry.message), ["pulled"]);
    writeFileSync(join(root, "a.fk"), "ERROR(second)\n");
    assert.deepEqual((await push.diagnostics(["a.fk"])).map((entry) => entry.message), ["second"]);
  } finally {
    await push.dispose();
  }
});

test("a request that gets no answer times out, and the server keeps working", async () => {
  const root = tempProject({ "a.fk": "hang ok\n" }, { git: false });
  const pool = createLspPool({ root, servers: fakeServers(), requestTimeoutMs: 400 });
  try {
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 1 }), /no answer to textDocument\/hover within 400 ms/);
    assert.equal(await pool.hover({ path: "a.fk", line: 1, column: 6 }), "word: ok");
    const controller = new AbortController();
    const pending = pool.hover({ path: "a.fk", line: 1, column: 1 }, controller.signal);
    controller.abort();
    await assert.rejects(pending, /cancelled/);
  } finally {
    await pool.dispose();
  }
});

test("a crashed server is restarted once, then its language is unavailable with a clear message", async () => {
  const root = tempProject({ "a.fk": "crash ok\n" }, { git: false });
  const pool = createLspPool({ root, servers: fakeServers() });
  try {
    assert.equal(await pool.hover({ path: "a.fk", line: 1, column: 7 }), "word: ok");
    const firstPid = pool.status()[0]!.pid!;
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 1 }), /exited \(code 3\)/);
    assert.equal(pool.supports("a.fk"), true, "one crash is forgiven");
    assert.equal(await pool.hover({ path: "a.fk", line: 1, column: 7 }), "word: ok", "restarted on the next question");
    assert.notEqual(pool.status()[0]!.pid, firstPid);
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 1 }), /exited/);
    assert.equal(pool.supports("a.fk"), false);
    assert.equal(pool.status()[0]!.state, "unavailable");
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 7 }), /failed twice .* unavailable for the rest of this session/);
    assert.deepEqual(await pool.diagnostics(["a.fk"]), [], "an unavailable language is left out of diagnostics");
  } finally {
    await pool.dispose();
  }
});

test("a server that never answers initialize is killed, retried once, then unavailable", async () => {
  const pidFile = join(scratchDir("lether-lsp-pid-"), "pids.json");
  const root = tempProject({ "a.fk": "ok\n" }, { git: false });
  const pool = createLspPool({ root, servers: fakeServers({ FAKE_LSP_SLOW_START: "1", FAKE_LSP_PIDFILE: pidFile }), startTimeoutMs: 300 });
  try {
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 1 }), /did not answer initialize within 300 ms/);
    const first = JSON.parse(readFileSync(pidFile, "utf8")) as { server: number; child: number };
    assert.ok(await until(() => !alive(first.server) && !alive(first.child)), "the stuck server and its child are gone");
    await assert.rejects(pool.hover({ path: "a.fk", line: 1, column: 1 }), /failed twice \(last: did not answer initialize/);
    assert.equal(pool.supports("a.fk"), false);
  } finally {
    await pool.dispose();
  }
});

test("dispose stops the server and its children, also when it ignores shutdown and SIGTERM", async () => {
  for (const stubborn of [false, true]) {
    const pidFile = join(scratchDir("lether-lsp-pid-"), "pids.json");
    const root = tempProject({ "a.fk": "ok\n" }, { git: false });
    const env: Record<string, string> = { FAKE_LSP_PIDFILE: pidFile, ...(stubborn ? { FAKE_LSP_IGNORE_SHUTDOWN: "1", FAKE_LSP_IGNORE_TERM: "1" } : {}) };
    const pool = createLspPool({ root, servers: fakeServers(env) });
    await pool.diagnostics(["a.fk"]);
    const pids = JSON.parse(readFileSync(pidFile, "utf8")) as { server: number; child: number };
    assert.ok(alive(pids.server) && alive(pids.child));
    await pool.dispose();
    assert.ok(await until(() => !alive(pids.server) && !alive(pids.child)), `stubborn=${stubborn}: server ${alive(pids.server)}, child ${alive(pids.child)}`);
    assert.equal(pool.supports("a.fk"), false);
  }
});

test("a server that is not installed is unsupported and nothing is spawned; resolution prefers the project's node_modules", async () => {
  const root = tempProject({ "a.py": "x = 1\n" }, { git: false });
  const pool = createLspPool({ root, servers: [{ language: "python", extensions: [".py"], command: "lether-no-such-language-server" }] });
  assert.equal(pool.supports("a.py"), false);
  assert.deepEqual(pool.status(), [{ language: "python", command: "lether-no-such-language-server", state: "not installed" }]);
  assert.deepEqual(await pool.diagnostics(["a.py"]), []);
  await assert.rejects(pool.hover({ path: "a.py", line: 1, column: 1 }), /No language server is installed for a.py/);
  await pool.dispose();

  const bin = scratchDir("lether-bin-");
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const file of [join(bin, "my-ls"), join(root, "node_modules/.bin/my-ls"), join(root, "rel-ls")]) {
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
  }
  assert.equal(resolveServer(root, "my-ls", bin, { trusted: true }), join(root, "node_modules/.bin/my-ls"));
  assert.equal(resolveServer(root, "my-ls", bin), join(bin, "my-ls"), "untrusted, the project's node_modules is not searched");
  assert.equal(resolveServer(scratchDir("lether-empty-"), "my-ls", bin), join(bin, "my-ls"));
  assert.equal(resolveServer(root, "rel-ls", `.:${root.slice(1)}`), undefined, "relative PATH entries are never searched");
  assert.equal(resolveServer(root, "../rel-ls", bin), undefined);
});

test("a real typescript-language-server, when one is installed", async (t) => {
  const root = tempProject({
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["*.ts"] }),
    "a.ts": "export const n: number = \"x\";\n",
  }, { git: false });
  if (!resolveServer(root, "typescript-language-server")) {
    t.skip("typescript-language-server is not on PATH");
    return;
  }
  const pool = createLspPool({ root });
  try {
    const found = await pool.diagnostics(["a.ts"]);
    assert.ok(found.some((entry) => entry.code === "2322"), JSON.stringify(found));
  } finally {
    await pool.dispose();
  }
});

test("a real pyright-langserver, when one is installed", async (t) => {
  const root = tempProject({ "app.py": "def add(a: int, b: int) -> int:\n    return a + b\n\nx: str = add(1, 2)\n" }, { git: false });
  if (!resolveServer(root, "pyright-langserver")) {
    t.skip("pyright-langserver is not on PATH");
    return;
  }
  const pool = createLspPool({ root, servers: [{ language: "python", extensions: [".py"], command: "pyright-langserver", args: ["--stdio"] }] });
  try {
    const found = await pool.diagnostics(["app.py"]);
    assert.ok(found.some((entry) => entry.severity === "error" && entry.line === 4), JSON.stringify(found));
    const definition = await pool.definition({ path: "app.py", line: 4, column: 10 });
    assert.deepEqual(definition.map((entry) => `${entry.path}:${entry.line}:${entry.column}`), ["app.py:1:5"]);
    assert.match((await pool.hover({ path: "app.py", line: 4, column: 10 })) ?? "", /def add\(\s*a: int,\s*b: int\s*\) -> int/);
    writeFileSync(join(root, "app.py"), "def add(a: int, b: int) -> int:\n    return a + b\n\nx: int = add(1, 2)\n");
    assert.deepEqual((await pool.diagnostics(["app.py"])).filter((entry) => entry.severity === "error"), []);
  } finally {
    await pool.dispose();
  }
});
