// The application says who wrote to an agent. What the person it works for
// writes is their word wherever they wrote it, and nobody else's is.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chainLink } from "../src/chain.js";
import { createFoundryClient } from "../src/client.js";
import { deliveryEvent, formatRunEvents, type FoundryConversationDelivery } from "../src/delegation.js";
import { authorityOf } from "../src/multiplayer.js";
import { definePlaybookAction } from "../src/playbook.js";
import type { FoundryRun, FoundryRuntime } from "../src/runtime.js";
import { FoundryServer } from "../src/server.js";
import type { FoundryTerminal } from "../src/terminals.js";
import { messageReceived, messages, messagesRoute } from "./fixtures/shop.js";
import { eventually, hire, open, playbook, requestOf, runsOf, said, withShop } from "./shop.js";

const ANN = "+351 910 000 001";
const OMAR = "+351 910 000 002";
const NOBODY = "+351 910 000 003";
const answer = definePlaybookAction({ id: "answer", description: "Answer" });
const listening = { playbooks: [playbook({ name: "messages", transmission: messages, match: { event: messageReceived }, directives: [{ action: answer, instruction: "Answer them." }] })] };

const PRINTERS = `
title: Which printer?
tabs:
  - id: pick
    label: Pick one
    buttons: [{ id: early, label: The early one }, { id: late, label: The late one }]
`;

/** What makes the agent record an answer that somebody gave it in words. */
const early = ({ id }: FoundryTerminal) => `[[glove_terminal_answer ${JSON.stringify({ terminal: id, tab: "pick", button: "early" })}]]`;

/** Whose answer the agent took it for. */
async function answeredBy(runtime: FoundryRuntime, { id }: FoundryTerminal) {
  const { by } = (await eventually(async () => (await runtime.terminals.get(id))!.answers[0], "the answer"));
  return by;
}

const [hers, his] = [chainLink.owner("messages", "1"), chainLink.event("messages", "2")];
const arrived = (eventId: string, message: string, chain: ReadonlyArray<string>) =>
  deliveryEvent({ kind: "transmission", pendingId: eventId, routeId: "messages", eventId, message, chain } as FoundryConversationDelivery);

let count = 0;
async function write(runtime: FoundryRuntime, from: string, text: string): Promise<FoundryRun> {
  const [run] = await runtime.dispatchInbound({ routeId: messagesRoute.id, eventId: `msg-${++count}`, threadKey: from, raw: { from, text } });
  return (await runtime.waitForRun(run!.id, { timeoutMs: 30_000 }))!;
}

describe("who wrote to an agent", () => {
  it("is nobody it can trust as soon as somebody else wrote as well", () => {
    const from = (chain?: ReadonlyArray<string>, sender?: string, child = false) => authorityOf({
      request: { agentId: "ann", conversationId: "chat", workspaceId: "acme", message: "", ...(chain ? { chain } : {}), source: { kind: "transmission", id: "messages", eventId: "1", threadKey: ANN, ...(sender ? { sender } : {}) } },
    }, child);
    assert.deepEqual(from([hers, "playbook:ann:messages"], "acme"), { kind: "person", id: "acme" });
    assert.deepEqual(from([hers, his]), { kind: "person", id: ANN, outside: true });
    assert.deepEqual(from(undefined, "acme"), { kind: "person", id: "acme", outside: true }, "only Foundry says that it is the owner's");
    assert.deepEqual(from([hers], "acme", true), { kind: "person", id: "acme", outside: true }, "a child has nobody's word");
  });

  it("shows in how the agent reads it", () => {
    const { text } = formatRunEvents([arrived("2", "his words", [his]), arrived("1", "her words", [hers, "playbook:ann:messages"])], "loop");
    assert.match(text, /^her words\n\n<events note="Delivered by external systems[^>]*>[^]*his words[^]*<\/events>$/);
    // Something that only came of her words isn't what she said.
    assert.match(formatRunEvents([arrived("3", "records changed", [hers, "run:r1"])], "loop").text, /^<events/);
  });

  it("is who the application says a message on a channel came from", { timeout: 60_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", listening);
    for (const [from, by] of [[ANN, { id: "acme", outside: false }], [OMAR, { id: "usr_omar", outside: true }], [NOBODY, { id: NOBODY, outside: true }]] as const) {
      const terminal = await open(runtime, "ann", PRINTERS);
      await write(runtime, from, early(terminal));
      assert.deepEqual(await answeredBy(runtime, terminal), by, from);

      const heard = String(said(await write(runtime, from, "Are you open?")));
      assert.match(heard, /Are you open\?/);
      assert.equal(heard.includes("not typed by the user"), by.outside, `${from}: ${heard}`);
    }
  }));

  it("is who the application says a message in its own chat came from", { timeout: 90_000 }, () => withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    const server = new FoundryServer(runtime, { port: 0 });
    const { url } = await server.listen();
    const client = createFoundryClient({ baseUrl: url });
    const terminal = () => open(runtime, "ann", PRINTERS);
    try {
      for (const [sender, by] of [[undefined, { outside: false }], ["acme", { id: "acme", outside: false }], ["usr_omar", { id: "usr_omar", outside: true }]] as const) {
        const one = await terminal();
        await client.send("ann", "ann-chat", early(one), { sender });
        assert.deepEqual(await answeredBy(runtime, one), by, String(sender));
      }

      // Steering goes on in the name of whoever had the turn, unless somebody else does it.
      for (const [sender, by] of [[undefined, { id: "usr_omar", outside: true }], ["acme", { id: "acme", outside: false }]] as const) {
        const one = await terminal();
        const counting = await client.send("ann", "ann-chat", "[[count_stock {}]]", { sender: "usr_omar" });
        await eventually(async () => (await runtime.getRun(counting.id))?.status === "running", "the count to begin");
        await counting.steer(early(one), { sender });
        assert.deepEqual(await answeredBy(runtime, one), by, `steered by ${sender}`);
      }

      // Programs that know the API of OpenAI say it the same way.
      const last = await terminal();
      const post = (body: object) => fetch(`${url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "ann", messages: [{ role: "user", content: early(last) }], ...body }) });
      assert.equal((await post({ sender: "" })).status, 400);
      assert.equal((await post({ sender: "usr_omar" })).status, 200);
      assert.deepEqual(await answeredBy(runtime, last), { id: "usr_omar", outside: true });
      assert.ok((await runsOf(runtime, "ann")).every((run) => requestOf(run).source?.kind !== "transmission"));
    } finally {
      await server.close();
    }
  }));
});
