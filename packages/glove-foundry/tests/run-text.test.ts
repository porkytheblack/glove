import assert from "node:assert/strict";
import { test } from "node:test";
import type { FoundryEvent } from "../src/observability.js";
import { RunText } from "../src/run-text.js";

/** A run that says things, and what somebody who reads only text gets of it. */
function listener() {
  const sent: string[] = [];
  const reply = new RunText("run_1", (text) => sent.push(text));
  let ids = 0;
  const event = (type: string, data: unknown, runId = "run_1") => ({ id: `event_${ids++}`, runId, type, data }) as FoundryEvent;
  return {
    reply, sent, event,
    says: (text: string) => reply.take(event("agent.text_delta", { text })),
    opens: (url: string, draft?: string) => reply.take(event("agent.terminal_opened", { id: "trm_1", url, ...(draft ? { draft } : {}) })),
  };
}

test("the link of a terminal follows the reply it was written in", () => {
  const { reply, sent, says, opens } = listener();
  says("Two are");
  says(" left.");
  opens("https://go.example.com/t/1", "d1");
  says("Done.");
  reply.end("Done.");
  assert.deepEqual(sent, ["Two are", " left.", "\nhttps://go.example.com/t/1\n", "Done."]);
  assert.equal(reply.text, sent.join(""));
});

test("a reply that is only a terminal waits for the text after it, or for the whole reply", () => {
  const first = listener();
  first.opens("https://go.example.com/t/1", "d1");
  assert.deepEqual(first.sent, []);
  first.says("Done.");
  first.reply.end("Done.");
  assert.deepEqual(first.sent, ["https://go.example.com/t/1\n", "Done."]);

  // Also what comes of a model that doesn't stream.
  const whole = listener();
  whole.opens("https://go.example.com/t/1", "d1");
  whole.reply.end("Two are left.\nhttps://go.example.com/t/1");
  assert.deepEqual(whole.sent, ["Two are left.\nhttps://go.example.com/t/1"]);
});

test("only what this run says counts, once, and not a terminal that a tool opened", () => {
  const { reply, sent, event, opens } = listener();
  const said = event("agent.text_delta", { text: "Hello." });
  reply.take(said);
  reply.take(said);
  reply.take(event("agent.text_delta", { text: "Somebody else." }, "run_2"));
  reply.take(event("agent.tool_use", { name: "look" }));
  reply.take(event("run.started", undefined));
  opens("https://go.example.com/t/2");
  assert.deepEqual(sent, ["Hello."]);
});
