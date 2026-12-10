import assert from "node:assert/strict";
import test from "node:test";
import { codeExtension } from "../src/code/extension.js";
import { createLether } from "../src/lether.js";
import { ScriptedModel, tempProject, tempState, type View } from "./helpers.js";

/** What the model reads after each of `calls`, in a real run through Glove and the gateway. */
async function seenAfter(calls: Array<{ call: string; input: Record<string, unknown> }>): Promise<string[]> {
  const seen: string[] = [];
  const model = new ScriptedModel({
    root: [
      ...calls.map((call, index) => (index === 0 ? call : (view: View) => { seen.push(view.lastResult); return call; })),
      (view: View) => { seen.push(view.lastResult); return { say: "done" }; },
    ],
  });
  const agent = createLether({ root: tempProject({ "src/a.ts": "export const a = 1;\n" }), stateDir: tempState(), model, mode: "accept-edits", extensions: [codeExtension({ card: false })] });
  try {
    await agent.run("Go.");
  } finally {
    await agent.dispose();
  }
  return seen;
}

test("a tool name one letter off is answered with the real one", async () => {
  const [seen] = await seenAfter([{ call: "task", input: { ops: [] } }]);
  assert.match(seen!, /No tool called task exists\. Did you mean tasks\b/);
});

test("invalid code input says what is wrong and what to send", async () => {
  const [unknownOp, missing] = await seenAfter([{ call: "code", input: { op: "definitions", symbol: "a" } }, { call: "code", input: { op: "outline" } }]);
  assert.match(unknownOp!, /Invalid input for code; nothing was run:\\n- op: Invalid option: expected one of \\"outline\\"\|\\"definition\\"\|\\"references\\"/);
  assert.match(missing!, /Give `path`: the file to outline\./);
});
