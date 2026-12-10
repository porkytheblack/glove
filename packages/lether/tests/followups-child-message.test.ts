import assert from "node:assert/strict";
import test from "node:test";
import { ScriptedModel } from "./helpers.js";
import { lether, project, results } from "./threads-helpers.js";

test("followups: a child given a narrow tool list keeps message and reaches its parent", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "reader", tools: ["read"], goal: "Read README.md and tell me what it says as you go." }] } },
      (view) => {
        assert.match(results(view), /<thread-report id="th_2" name="reader"[^>]*status="done">\nDone reading\./);
        // The child's note to its parent reached the parent's conversation.
        assert.match(view.transcript, /<thread-message id="m_2" from="th_2" name="reader" relation="child" to="th_1" kind="note">\nHalfway: README\.md is short\.\n<\/thread-message>/);
        return { say: "The reader reported back." };
      },
    ],
    th_2: [
      { call: "message", input: { to: "parent", body: "Halfway: README.md is short." } },
      (view) => {
        assert.match(results(view), /Sent m_2 to th_1/);
        return { say: "Done reading." };
      },
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Have a child read the README.");
  assert.equal(result.text, "The reader reported back.");
  const child = model.requests.filter((request) => request.thread === "th_2");
  assert.ok(child.length > 0);
  // Exactly the tool it was given, plus message: nothing else came back with it.
  assert.deepEqual([...new Set(child.flatMap((request) => request.tools))].sort(), ["message", "read"]);
  assert.deepEqual(agent.session.threads.log().map((message) => `${message.from}>${message.to} ${message.kind}`), ["th_1>th_2 brief", "th_2>th_1 note"]);
  assert.ok(agent.session.threads.log().every((message) => message.deliveredAt), "the note was delivered");
});
