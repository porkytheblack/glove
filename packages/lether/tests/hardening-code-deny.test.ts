import assert from "node:assert/strict";
import test from "node:test";
import { codeExtension } from "../src/code/extension.js";
import { createLether } from "../src/lether.js";
import { PermissionPolicy } from "../src/permissions.js";
import { TS_WORKSPACE } from "./code-helpers.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";

test("deny: [\"code\"] is a policy denial at the gateway, not an allowed call with a failed result", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "code", input: { op: "outline", path: "packages/api/src/routes.ts" } },
      { say: "Could not use the code tool." },
    ],
  });
  const agent = createLether({
    root: tempProject(TS_WORKSPACE), stateDir: tempState(), model,
    rules: { deny: ["code"] },
    extensions: [codeExtension({ card: false, warm: false })],
  });
  try {
    await agent.run("Outline the routes.");
    const calls = agent.calls().filter((call) => call.tool === "code");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.decision, "deny", "the record says the policy denied it");
    assert.match(model.seenBy("root")[1]!.lastResult, /Not run: Denied by rule code\./);
  } finally {
    await agent.dispose();
  }
});

test("rules written for the tool the model called also apply when another tool's rules decide it", () => {
  const policy = new PermissionPolicy({ rules: { deny: ["code(secret/**)"], ask: ["verify"], allow: ["shell(npm test)"] } });
  assert.equal(policy.decide({ tool: "read", kind: "read", paths: ["src/a.ts"], via: "code" }).decision, "allow");
  assert.equal(policy.decide({ tool: "read", kind: "read", paths: ["secret/key.ts"], via: "code" }).decision, "deny");
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "npm test" }).decision, "allow");
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "npm test", via: "verify" }).decision, "ask");
  const headless = new PermissionPolicy({ rules: { ask: ["code"] }, headless: true });
  assert.equal(headless.decide({ tool: "read", kind: "read", paths: ["src/a.ts"], via: "code" }).decision, "deny");
});
