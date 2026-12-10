import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { connect } from "../src/client.js";
import { ScriptedModel, tempProject, testDaemon } from "./helpers.js";

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..");

test("surface.vision holds for the default model; a session on an alias takes images only when visionModels names it", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const models: Record<string, ScriptedModel> = { default: new ScriptedModel({}), eyes: new ScriptedModel({}), blind: new ScriptedModel({}) };
  const daemon = await testDaemon({
    roots: [root],
    resolveModel: (name) => models[name ?? "default"],
    surface: { vision: true, visionModels: ["eyes"] },
  });
  try {
    const client = connect({ home: daemon.home });
    const seen: Record<string, boolean> = {};
    for (const model of [undefined, "eyes", "blind"]) {
      const session = await client.createSession({ root, trust: "trusted", ...(model ? { model } : {}) });
      const { lether } = daemon.sessions.surface(session.id);
      seen[model ?? "default"] = lether.session.visionFor(lether.root);
    }
    assert.deepEqual(seen, { default: true, eyes: true, blind: false });
  } finally {
    await daemon.close();
  }
});

test("without surface.vision a session's vision is off (the settings' default)", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: () => new ScriptedModel({}) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    const { lether } = daemon.sessions.surface(session.id);
    assert.equal(lether.session.visionFor(lether.root), false);
  } finally {
    await daemon.close();
  }
});

test("letherd refuses --vision with --no-vision, and a --vision-model that is not an alias, before it starts", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const letherd = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", join(PACKAGE, "src", "main.ts"), "--provider", "openrouter", ...args], { cwd: PACKAGE, env, encoding: "utf8", timeout: 60_000 });
  const both = letherd("--vision", "--no-vision");
  assert.equal(both.status, 1, both.stderr);
  assert.match(both.stderr, /Give --vision or --no-vision, not both\./);
  const unknown = letherd("--vision-model", "eyes");
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stderr, /--vision-model eyes: name a --model-alias\./);
});
