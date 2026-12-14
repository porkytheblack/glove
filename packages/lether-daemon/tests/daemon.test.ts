import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { connect, LetherdError } from "../src/client.js";
import { startDaemon } from "../src/daemon.js";
import { daemonFile, DaemonRunningError, lockFile, readDaemonFile } from "../src/daemon-file.js";
import { modelQueue, raw, ScriptedModel, tempHome, tempProject, testDaemon } from "./helpers.js";

const model = () => modelQueue(new ScriptedModel({ root: [{ say: "hi" }] }));

function headers(daemon: { port: number; token: string }, extra: Record<string, string> = {}): Record<string, string> {
  return { host: `127.0.0.1:${daemon.port}`, authorization: `Bearer ${daemon.token}`, ...extra };
}

test("every request needs the token: none and a wrong one are refused, health says nothing about sessions", async () => {
  const daemon = await testDaemon({ resolveModel: model() });
  try {
    const none = await raw(daemon.port, { path: "/health", headers: { host: `127.0.0.1:${daemon.port}` } });
    assert.equal(none.status, 401);
    assert.match(String(none.headers["www-authenticate"]), /Bearer/);
    const wrong = await raw(daemon.port, { path: "/sessions", headers: headers(daemon, { authorization: `Bearer ${"0".repeat(64)}` }) });
    assert.equal(wrong.status, 401);
    assert.ok(!wrong.body.includes(daemon.token));
    const short = await raw(daemon.port, { path: "/sessions", headers: headers(daemon, { authorization: "Bearer x" }) });
    assert.equal(short.status, 401);
    const notBearer = await raw(daemon.port, { path: "/health", headers: headers(daemon, { authorization: `Basic ${daemon.token}` }) });
    assert.equal(notBearer.status, 401);
    // An unknown route without the token is 401 too: nothing about the API leaks before auth.
    assert.equal((await raw(daemon.port, { path: "/nope", headers: { host: `127.0.0.1:${daemon.port}` } })).status, 401);

    const health = await raw(daemon.port, { path: "/health", headers: headers(daemon) });
    assert.equal(health.status, 200);
    const body = JSON.parse(health.body) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["ok", "startedAt", "version"]);
    assert.equal(health.headers["cache-control"], "no-store");

    const client = connect({ home: daemon.home });
    assert.equal((await client.health()).ok, true);
  } finally {
    await daemon.close();
  }
});

test("daemon.json is written 0600 with pid, port, token, startedAt and version, and removed on close", async () => {
  const home = tempHome();
  const daemon = await testDaemon({ home, resolveModel: model() });
  let closed = false;
  try {
    const file = daemonFile(home);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, ".lether")).mode & 0o077, 0, "the directory is private too");
    const info = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal(info.pid, process.pid);
    assert.equal(info.port, daemon.port);
    assert.match(String(info.token), /^[0-9a-f]{64}$/, "32 random bytes");
    assert.equal(typeof info.startedAt, "string");
    assert.equal(typeof info.version, "string");
    assert.ok(existsSync(lockFile(home)));
    await daemon.close();
    closed = true;
    assert.ok(!existsSync(file), "the file is gone after a clean shutdown");
    assert.ok(!existsSync(lockFile(home)), "so is the lock");
  } finally {
    if (!closed) await daemon.close();
  }
});

test("a second daemon for the same home refuses to start; a stale lock and file are taken over", async () => {
  const home = tempHome();
  const first = await testDaemon({ home, resolveModel: model() });
  try {
    await assert.rejects(testDaemon({ home, resolveModel: model() }), DaemonRunningError);
    assert.equal(readDaemonFile(home)?.token, first.token, "the refused start left the first daemon's file alone");
  } finally {
    await first.close();
  }

  // A daemon that died without cleaning up: its pid is gone, its files remain.
  const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
  mkdirSync(join(home, ".lether"), { recursive: true });
  writeFileSync(lockFile(home), `${dead}\n`);
  writeFileSync(daemonFile(home), JSON.stringify({ pid: dead, port: 1, host: "127.0.0.1", token: "a".repeat(64), startedAt: new Date().toISOString(), version: "0" }));
  const second = await testDaemon({ home, resolveModel: model() });
  try {
    assert.equal(second.tookOverFrom, dead);
    assert.equal(readDaemonFile(home)?.pid, process.pid);
    assert.equal(readDaemonFile(home)?.token, second.token);
  } finally {
    await second.close();
  }
});

test("a non-loopback bind is refused without the explicit option", async () => {
  await assert.rejects(startDaemon({ home: tempHome(), host: "0.0.0.0", resolveModel: model() }), /loopback/);
});

test("roots: only under the allowlist, resolved through symlinks", async () => {
  const allowed = tempProject({ "a.txt": "one\n" });
  mkdirSync(join(allowed, "pkg"));
  const outside = tempProject({ "b.txt": "x\n" });
  symlinkSync(outside, join(allowed, "escape"));
  const daemon = await testDaemon({ roots: [allowed], resolveModel: model() });
  try {
    const client = connect({ home: daemon.home });
    for (const root of ["/", outside, join(allowed, "escape"), tmpdir()]) {
      await assert.rejects(client.createSession({ root }), (error: LetherdError) => error.status === 403, root);
    }
    await assert.rejects(client.createSession({ root: "relative/path" }), (error: LetherdError) => error.status === 400);
    await assert.rejects(client.createSession({ root: join(allowed, "missing") }), (error: LetherdError) => error.status === 400);
    const inside = await client.createSession({ root: join(allowed, "pkg") });
    assert.equal(inside.status, "idle");
    await client.closeSession(inside.id);
  } finally {
    await daemon.close();
  }

  const none = await testDaemon({ resolveModel: model() });
  try {
    await assert.rejects(connect({ home: none.home }).createSession({ root: allowed }), (error: LetherdError) => error.status === 403, "no roots: every root refused");
  } finally {
    await none.close();
  }
});

test("bodies: size bound, JSON only, validated with no values echoed", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: model(), maxBodyBytes: 2048 });
  try {
    const json = (body: unknown) => ({ method: "POST", path: "/sessions", headers: headers(daemon, { "content-type": "application/json" }), body: JSON.stringify(body) });
    const big = await raw(daemon.port, { ...json({ root, label: "x".repeat(5000) }) });
    assert.equal(big.status, 413);
    const notJson = await raw(daemon.port, { method: "POST", path: "/sessions", headers: headers(daemon, { "content-type": "application/json" }), body: "{nope" });
    assert.equal(notJson.status, 400);
    const wrongType = await raw(daemon.port, { method: "POST", path: "/sessions", headers: headers(daemon, { "content-type": "text/plain" }), body: "{}" });
    assert.equal(wrongType.status, 415);
    const secret = "sk-ant-api03-SECRETSECRETSECRET";
    const unknownField = await raw(daemon.port, json({ root, model: "default", endpoint: secret }));
    assert.equal(unknownField.status, 400);
    assert.ok(!unknownField.body.includes(secret), "the error names the field, not its value");
    const badMode = await raw(daemon.port, json({ root, mode: "yolo" }));
    assert.equal(badMode.status, 400);
    assert.match(JSON.parse(badMode.body).error as string, /mode/);
    const unknownModel = await raw(daemon.port, json({ root, model: "https://evil.example/v1" }));
    assert.equal(unknownModel.status, 400, "a model is a configured name, never a URL");
    const missing = await raw(daemon.port, json({}));
    assert.equal(missing.status, 400);
    const badId = await raw(daemon.port, { path: "/sessions/..%2f..%2fetc", headers: headers(daemon) });
    assert.equal(badId.status, 404);
    const wrongMethod = await raw(daemon.port, { method: "PUT", path: "/sessions", headers: headers(daemon) });
    assert.equal(wrongMethod.status, 405);
  } finally {
    await daemon.close();
  }
});

test("Host and Origin: a rebinding host and a web page are refused, an allowed origin is not", async () => {
  const daemon = await testDaemon({ resolveModel: model(), allowedOrigins: ["http://127.0.0.1:5173"] });
  try {
    const rebound = await raw(daemon.port, { path: "/health", headers: headers(daemon, { host: `evil.example:${daemon.port}` }) });
    assert.equal(rebound.status, 421);
    const otherPort = await raw(daemon.port, { path: "/health", headers: headers(daemon, { host: "127.0.0.1:1" }) });
    assert.equal(otherPort.status, 421);
    assert.equal((await raw(daemon.port, { path: "/health", headers: headers(daemon, { host: `localhost:${daemon.port}` }) })).status, 200);
    const page = await raw(daemon.port, { path: "/health", headers: headers(daemon, { origin: "https://evil.example" }) });
    assert.equal(page.status, 403, "a page with the token still cannot drive the daemon");
    const nullOrigin = await raw(daemon.port, { path: "/health", headers: headers(daemon, { origin: "null" }) });
    assert.equal(nullOrigin.status, 403);
    const allowed = await raw(daemon.port, { path: "/health", headers: headers(daemon, { origin: "http://127.0.0.1:5173" }) });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers["access-control-allow-origin"], "http://127.0.0.1:5173");
    const preflight = await raw(daemon.port, { method: "OPTIONS", path: "/sessions", headers: { host: `127.0.0.1:${daemon.port}`, origin: "http://127.0.0.1:5173" } });
    assert.equal(preflight.status, 204);
    const badPreflight = await raw(daemon.port, { method: "OPTIONS", path: "/sessions", headers: { host: `127.0.0.1:${daemon.port}`, origin: "https://evil.example" } });
    assert.equal(badPreflight.status, 403);
  } finally {
    await daemon.close();
  }
});

test("the letherd bin: starts, prints where it listens (not the token), and stops cleanly on SIGTERM", async () => {
  const home = tempHome();
  const root = tempProject({ "a.txt": "one\n" });
  const env: NodeJS.ProcessEnv = { ...process.env, LETHER_PROVIDER: "openrouter", LETHER_MODEL: "test/model" };
  // A nested process must not inherit the test runner's context.
  delete env.NODE_TEST_CONTEXT;
  const main = join(import.meta.dirname, "..", "src", "main.ts");
  const child = spawn(process.execPath, ["--import", "tsx", main, "--home", home, "--root", root], { env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    let out = "";
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
    const started = await new Promise<{ url: string; pid: number; file: string }>((resolveLine, reject) => {
      const timer = setTimeout(() => reject(new Error(`letherd did not start: ${err}`)), 60_000);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        if (out.includes("\n")) {
          clearTimeout(timer);
          resolveLine(JSON.parse(out.split("\n")[0]!) as { url: string; pid: number; file: string });
        }
      });
      child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`letherd exited ${code}: ${err}`)); });
    });
    assert.equal(started.pid, child.pid);
    const info = readDaemonFile(home)!;
    assert.ok(!out.includes(info.token), "the token is not printed");
    assert.equal((await connect({ home }).health()).ok, true);
    const exited = new Promise<number | null>((resolveExit) => child.once("exit", (code) => resolveExit(code)));
    child.kill("SIGTERM");
    assert.equal(await exited, 0);
    assert.ok(!existsSync(daemonFile(home)));
    assert.ok(!existsSync(lockFile(home)));
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
