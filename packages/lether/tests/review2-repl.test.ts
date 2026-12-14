import assert from "node:assert/strict";
import test from "node:test";
import { createLether, type HookPayload, type LetherTool } from "../src/index.js";
import { mcpFunctions } from "../src/assemble/groups.js";
import { replExtension } from "../src/repl/index.js";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";
import { REPL_PROJECT, replSession, run } from "./repl-helpers.js";

const PROJECT = { ...REPL_PROJECT, "secret.txt": "SENTINEL-HOOK-SECRET\n" };

test("a PreToolUse hook that denies read blocks fs.read inside a program", async () => {
  const session = replSession(PROJECT);
  session.hooks.on("PreToolUse", () => ({ decision: "deny", reason: "hook blocks reads" }), { matcher: "read" });
  const out = await run(session, `return fs.read("secret.txt")`);
  assert.equal(out.ok, false, out.text);
  assert.ok(!out.text.includes("SENTINEL-HOOK-SECRET"), out.text);
  assert.match(out.text, /hook blocks reads/);
});

test("a program's functions emit PreToolUse and PostToolUse under the direct tools' names and input shapes", async () => {
  const session = replSession(PROJECT);
  const seen: HookPayload[] = [];
  session.hooks.on("PreToolUse", (payload) => { seen.push(payload); });
  session.hooks.on("PostToolUse", (payload) => { seen.push(payload); });
  const out = await run(session, `
const hits = fs.grep("parseConfig", { glob: "*.ts" });
const files = fs.glob("src/*.ts");
return [fs.read("src/util.ts", { limit: 1 }), hits.length, files.length];`);
  assert.equal(out.ok, true, out.text);
  const pre = seen.filter((payload) => payload.event === "PreToolUse").map((payload) => [payload.tool, payload.input]);
  assert.deepEqual(pre, [
    ["grep", { pattern: "parseConfig", glob: "*.ts" }],
    ["glob", { pattern: "src/*.ts" }],
    ["read", { path: "src/util.ts", limit: 1 }],
  ]);
  const post = seen.filter((payload) => payload.event === "PostToolUse");
  assert.deepEqual(post.map((payload) => payload.tool), ["grep", "glob", "read"]);
  assert.match(String(post[2]!.result), /unrelated/);
  for (const payload of seen) assert.equal(payload.thread, session.root.id);
});

test("a hook deny on one path leaves the rest of the program working, and the refusal is listed", async () => {
  const session = replSession(PROJECT);
  session.hooks.on("PreToolUse", (payload) => ((payload.input as { path?: string }).path === "secret.txt" ? { decision: "deny", reason: "not that file" } : undefined), { matcher: "read" });
  const out = await run(session, `
let secret;
try { secret = fs.read("secret.txt"); } catch (e) { secret = "refused"; }
return [secret, fs.read("src/util.ts").trim()];`);
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /\["refused","export const unrelated = 1;"\]/);
  assert.match(out.text, /refused inside the program:\n- fs\.read\(secret\.txt\): not that file/);
});

test("git functions that show a file's content are seen by read hooks", async () => {
  const session = replSession(PROJECT);
  const seen: Array<string | undefined> = [];
  session.hooks.on("PreToolUse", (payload) => { seen.push(payload.tool); });
  session.hooks.on("PreToolUse", () => ({ decision: "deny", reason: "hook blocks reads" }), { matcher: "read" });
  const out = await run(session, `return git.show("HEAD", "secret.txt")`);
  assert.deepEqual(seen, ["shell", "read"]);
  assert.equal(out.ok, false, out.text);
  assert.ok(!out.text.includes("SENTINEL-HOOK-SECRET"), out.text);
});

test("an MCP function is seen by hooks under the bridged tool's name", async () => {
  let ran = 0;
  const bridged: LetherTool<Record<string, unknown>> = {
    name: "docs__lookup",
    description: "look something up",
    kind: "read",
    jsonSchema: { type: "object", properties: { q: { type: "string" } } },
    async run() { ran++; return { ok: true, text: "\"SENTINEL-MCP\"" }; },
  };
  const extension = replExtension();
  extension.registerFunctions("docs", mcpFunctions("docs", [bridged]), { description: "docs" });
  const session = replSession(PROJECT, { mode: "auto" });
  const seen: Array<[string | undefined, unknown]> = [];
  session.hooks.on("PreToolUse", (payload) => { seen.push([payload.tool, payload.input]); return payload.tool === "docs__lookup" ? { decision: "deny", reason: "no docs" } : undefined; });
  const out = await run(session, `return docs.lookup({ q: "x" })`, {}, extension);
  assert.equal(out.ok, false, out.text);
  assert.equal(ran, 0);
  assert.deepEqual(seen, [["docs__lookup", { q: "x" }]]);
});

test("through the gateway, execute_js is emitted once and its inner read once, and a read deny holds", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "execute_js", input: { code: `return fs.read("secret.txt")` } },
      { say: "done" },
    ],
  });
  const agent = createLether({ root: tempProject(PROJECT), stateDir: tempState(), model, extensions: [replExtension()] });
  const tools: Array<string | undefined> = [];
  agent.session.hooks.on("PreToolUse", (payload) => { tools.push(payload.tool); return payload.tool === "read" ? { decision: "deny", reason: "hook blocks reads" } : undefined; });
  await agent.run("read the secret");
  assert.deepEqual(tools, ["execute_js", "read"]);
  const [, second] = model.seenBy("root");
  assert.ok(!second!.transcript.includes("SENTINEL-HOOK-SECRET"));
  assert.match(second!.lastResult, /hook blocks reads/);
});
