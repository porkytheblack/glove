import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tempHome } from "./cli-helpers.js";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The built entry when there is one, else the source through tsx. */
function entry(): string[] {
  const built = join(packageDir, "dist", "main.js");
  if (existsSync(built)) return [built];
  return ["--import", "tsx", join(packageDir, "src", "main.ts")];
}

function lether(args: string[], home: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  // A child started under `node --test` would otherwise report to the parent's runner.
  delete env.NODE_TEST_CONTEXT;
  for (const key of Object.keys(env)) if (key.startsWith("LETHER_")) delete env[key];
  return new Promise((resolve) => {
    execFile(process.execPath, [...entry(), ...args], { cwd: packageDir, env, timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : error ? 1 : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

test("the lether process: --help and --version exit 0; a usage error exits 2", async () => {
  const home = tempHome();
  const help = await lether(["--help"], home);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^lether: a coding agent/);
  assert.match(help.stdout, /Exit codes/);

  const version = await lether(["--version"], home);
  assert.equal(version.code, 0, version.stderr);
  assert.match(version.stdout, /^lether \d+\.\d+\.\d+ \(lether \d+\.\d+\.\d+, glove-core \d+\.\d+\.\d+, node \d+/);

  const bad = await lether(["--nope"], home);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /Unknown option '--nope'/);
});

test("the lether process: -p with no model configured exits 2 and names the variables", async () => {
  const home = tempHome();
  const out = await lether(["-p", "hello"], home);
  assert.equal(out.code, 2, out.stderr);
  assert.match(out.stderr, /LETHER_PROVIDER/);
});

test("the lether process: a reader that has gone away (EPIPE) is not a crash", async () => {
  const home = tempHome();
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [...entry(), "--help"], { cwd: packageDir, env, stdio: ["ignore", "pipe", "pipe"] });
  // Like `lether --help | head -0`: the reading end closes before anything is written.
  child.stdout.destroy();
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const code = await new Promise<number | null>((resolve) => child.on("close", (exit) => resolve(exit)));
  assert.doesNotMatch(stderr, /Unhandled 'error' event|EPIPE/);
  assert.equal(code, 0, stderr);
});
