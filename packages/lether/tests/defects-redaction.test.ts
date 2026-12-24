import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { EnvSecrets, createLether, isCredentialEnvName, isMaskableValue } from "../src/index.js";
import { eventsExtension } from "../src/events/index.js";
import { openSession } from "../src/store/index.js";
import { ScriptedModel, tempProject, tempState, type View } from "./helpers.js";
import { tempHome } from "./store-helpers.js";

/** A made-up value: it only has to be long enough to be masked. */
const TOKEN = "not-a-real-token-fixture-0001";

/** Every file under `dir`, as text. */
function allText(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    out += statSync(path).isDirectory() ? allText(path) : readFileSync(path).toString("latin1");
  }
  return out;
}

async function runWithSecret(options: { redactEnvironment?: boolean }) {
  const env = { LETHER_TEST_API_TOKEN: TOKEN, LETHER_TEST_PASSWORD: "hunter2", LETHER_TEST_SECRET: "changeme" };
  Object.assign(process.env, env);
  try {
    const root = tempProject({ "a.txt": "a\n" });
    const home = tempHome();
    const opened = await openSession({ root, home, session: "new" });
    const events = eventsExtension({ external: false });
    let seen = "";
    const model = new ScriptedModel({
      root: [
        { call: "shell", input: { command: "printf '%s %s %s\\n' \"$LETHER_TEST_API_TOKEN\" \"$LETHER_TEST_PASSWORD\" \"$LETHER_TEST_SECRET\"" } },
        (view: View) => { seen = view.lastResult; return { say: "printed" }; },
      ],
    });
    const agent = createLether({
      root, stateDir: tempState(), model, mode: "accept-edits", rules: { allow: ["shell(printf *)"] },
      ...options, extensions: [opened.extension, events.extension],
    });
    await agent.run("Print the variables.");
    await agent.dispose();
    return { seen, events: JSON.stringify(events.history()), stored: allText(home) };
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

test("a credential-named variable's value is masked in a shell result, the events and the stored conversation, by default", async () => {
  const { seen, events, stored } = await runWithSecret({});
  assert.ok(!seen.includes(TOKEN), seen);
  assert.match(seen, /\[REDACTED:\$LETHER_TEST_API_TOKEN\] hunter2 changeme/, "short values and plain words are left");
  assert.ok(events.includes("[REDACTED:$LETHER_TEST_API_TOKEN]") && !events.includes(TOKEN), "events");
  assert.ok(stored.includes("[REDACTED:$LETHER_TEST_API_TOKEN]"), "the stored conversation holds the result");
  assert.ok(!stored.includes(TOKEN), "the stored conversation holds the secret");
});

test("redactEnvironment: false leaves environment values as they are", async () => {
  const { seen } = await runWithSecret({ redactEnvironment: false });
  assert.match(seen, new RegExp(`${TOKEN} hunter2 changeme`));
});

test("which names and values are masked", () => {
  for (const name of ["API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "CLIENT_SECRET", "DB_PASSWORD", "AWS_CREDENTIALS", "NPM_AUTH", "APIKEY", "SSH_PASS"]) {
    assert.ok(isCredentialEnvName(name), name);
  }
  for (const name of ["KEYBOARD_LAYOUT", "GIT_AUTHOR_NAME", "PATH", "HOME", "TOKENIZERS_PARALLELISM"]) {
    assert.ok(!isCredentialEnvName(name), name);
  }
  assert.equal(isMaskableValue("hunter2"), false);
  assert.equal(isMaskableValue("changeme"), false);
  assert.equal(isMaskableValue("password"), false);
  assert.equal(isMaskableValue("s3cr3t-value"), true);
  assert.equal(isMaskableValue("averylongplainpassphrase"), true);
});

test("masking is linear in the text: a large tool result costs about the same per byte as a small one", () => {
  const env: NodeJS.ProcessEnv = {};
  for (let i = 0; i < 30; i++) env[`SERVICE_${i}_TOKEN`] = `secret-${i}-${"x".repeat(i)}-9`;
  const secrets = new EnvSecrets(() => env);
  const line = "ordinary build output with numbers 12345 and paths src/a/b.ts secret-7-xxxxxxx-9\n";
  const time = (size: number) => {
    const text = line.repeat(Math.ceil(size / line.length));
    secrets.mask(text);
    const started = process.hrtime.bigint();
    const masked = secrets.mask(text);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(!masked.includes("secret-7-xxxxxxx-9"));
    return ms;
  };
  const small = time(1_000_000);
  const large = time(8_000_000);
  // Linear would be 8x; quadratic 64x. A generous bound for a busy machine.
  assert.ok(large < small * 24 + 50, `1 MB: ${small.toFixed(1)} ms, 8 MB: ${large.toFixed(1)} ms`);
  console.log(`masking 1 MB: ${small.toFixed(1)} ms, 8 MB: ${large.toFixed(1)} ms (30 variables)`);
});
