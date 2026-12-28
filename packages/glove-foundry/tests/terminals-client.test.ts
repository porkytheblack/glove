import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { StoredTerminal, TerminalObject } from "glove-terminals";
import { nodeListener } from "glove-terminals/node";
import { createFoundryClient } from "../src/client.js";
import { FoundryRuntime } from "../src/runtime.js";
import { FoundryServer } from "../src/server.js";
import { createTerminalHandler, type FoundryTerminal, type TerminalAccessDecision } from "../src/terminal-handler.js";
import { DESIGN, ann, ended, eventually, hire, omar, open, requestOf, withShop } from "./shop.js";

// An application in a process of its own has nothing but the runtime's HTTP
// API. What it does there has to come to the same as what the runtime does.

const OBJECT = "application/vnd.glove.terminal+json";

const RECEIPT = `
title: Which printer?
prompt: The old one is broken.
tabs:
  - id: pick
    label: Pick one
    inputs: [{ id: why, kind: text, label: Why }, { id: receipt, kind: file, label: The receipt, required: false }]
    buttons: [{ id: early, label: The early one }, { id: late, label: The late one }]
`;

/** The runtime's own server, on a port that stays the same when it starts again. */
async function serve(runtime: FoundryRuntime, port = 0) {
  const server = new FoundryServer(runtime, { port });
  const { url, port: taken } = await server.listen();
  return { port: taken, url, client: createFoundryClient({ baseUrl: url }), close: () => server.close() };
}

test("an application serves the links from its own process, and what people do there reaches the agent", { timeout: 90_000 }, async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "maya");
    const terminal = await open(runtime, "maya", RECEIPT);
    const foundry = await serve(runtime);

    const asked: FoundryTerminal[] = [];
    const access = ({ request, terminal: opened }: { readonly request: Request; readonly terminal: FoundryTerminal }): TerminalAccessDecision => {
      asked.push(opened);
      const user = request.headers.get("cookie");
      if (!user) return { access: "sign_in", signInUrl: "/sign-in" };
      return { access: "full", by: { id: user, name: user, outside: user !== opened.ownerId } };
    };
    const app = createServer(nodeListener(createTerminalHandler({ foundry: foundry.client, access })));
    await new Promise<void>((listening) => app.listen(0, "127.0.0.1", listening));
    const link = `http://127.0.0.1:${(app.address() as AddressInfo).port}/t/${terminal.token}`;
    try {
      const page = await fetch(link, { headers: { cookie: "acme" } });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<title>Which printer\?<\/title>/);
      assert.deepEqual({ owner: asked[0]!.ownerId, agent: asked[0]!.agent, conversation: asked[0]!.conversationId }, { owner: "acme", agent: "maya", conversation: "maya-chat" });

      const stranger = await fetch(link, { headers: { accept: OBJECT } });
      assert.equal(stranger.status, 401);
      assert.equal((await stranger.json() as TerminalObject).document.tabs, undefined, "somebody who has to sign in first is shown the title alone");

      // Somebody else has the link open, and sees the answer come in.
      const watching = await fetch(`${link}/stream`, { headers: { cookie: "omar" } });
      const seen = watching.body!.pipeThrough(new TextDecoderStream()).getReader();

      const uploaded = await fetch(`${link}/files`, {
        method: "POST", headers: { cookie: "omar", "content-type": "image/png", "content-disposition": "attachment; filename*=UTF-8''old%20printer%20%F0%9F%96%A8.png" }, body: new Uint8Array([137, 80, 78, 71]),
      });
      const { file } = await uploaded.json() as { readonly file: string };
      assert.equal(uploaded.status, 200);
      const now = await foundry.client.terminals.get(terminal.id);
      assert.deepEqual(now?.files, { [file]: { name: "old printer \u{1F5A8}.png", type: "image/png", size: 4 } });

      const answered = await fetch(`${link}/acts`, {
        method: "POST", headers: { cookie: "omar", "content-type": "application/json" },
        body: JSON.stringify({ key: "one", revision: now!.revision, acts: [{ act: "tap", tab: "pick", button: "early", inputs: { why: "It is quiet", receipt: [file] } }] }),
      });
      assert.deepEqual([answered.status, (await answered.json() as { readonly outcome: string }).outcome], [200, "answered"]);

      let text = "";
      while (!text.includes('"status":"resolved"')) {
        const { done, value } = await seen.read();
        assert.equal(done, false, "the stream ended before it told of the answer");
        text += value;
      }
      await seen.cancel();

      const heard = await ended(runtime, "maya", (run) => requestOf(run).source?.kind === "terminal", "the run that hears of the answer");
      assert.equal(requestOf(heard).source?.outside, true, "omar isn't who the agent works for");
      assert.match(String((heard.output as { readonly value: unknown }).value), /It is quiet/);

      const nowhere = await fetch(`${link.slice(0, -4)}aaaa`, { headers: { cookie: "acme" } });
      assert.equal(nowhere.status, 404);
    } finally {
      app.closeAllConnections();
      await new Promise((closed) => app.close(closed));
      await foundry.close();
    }
  });
});

test("the client's terminals do what the runtime's own do", { timeout: 90_000 }, async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "maya");
    await hire(runtime, "noor");
    const first = await open(runtime, "maya", RECEIPT);
    const second = await open(runtime, "noor", RECEIPT);
    let server = await serve(runtime);
    const { client, port } = server;
    try {
      assert.deepEqual((await client.terminals.list()).map(({ id }) => id), [second.id, first.id]);
      assert.deepEqual(await client.terminals.list({ agentId: "maya", conversationId: "maya-chat", status: "open" }), await runtime.terminals.list({ agentId: "maya" }));
      assert.deepEqual(await client.terminals.list({ conversationId: "nobody's" }), []);
      assert.deepEqual(await client.terminals.get(first.id), await runtime.terminals.get(first.id));
      assert.deepEqual(await client.terminals.find(first.token), await runtime.terminals.find(first.token));
      assert.deepEqual(await client.terminals.read(first.id, ann), await runtime.terminals.read(first.id, ann));
      assert.deepEqual(await client.terminals.read(first.id, { access: "sign_in", sign_in_url: "/in" }), await runtime.terminals.read(first.id, { access: "sign_in", sign_in_url: "/in" }));

      // The connection breaks, a change is made, and the watcher still hears of it, once.
      const heard: StoredTerminal[] = [];
      const stop = client.terminals.watch(first, (terminal) => { heard.push(terminal); });
      const act = { key: "note", revision: first.revision, acts: [{ act: "tap", tab: "pick", button: "late", inputs: { why: "Cheaper" } }] } as const;
      await server.close();
      const reply = await runtime.terminals.act(first.id, act, omar);
      assert.equal(reply.outcome, "answered");
      server = await serve(runtime, port);
      const change = await eventually(() => heard.find(({ status }) => status === "resolved"), "the change made while nobody was connected");
      assert.equal(change.answers[0]?.button, "late");
      assert.equal(new Set(heard.map(({ revision }) => revision)).size, heard.length, "no version twice");
      stop();
      assert.deepEqual(await client.terminals.act(first.id, act, omar), await runtime.terminals.act(first.id, act, omar), "the same request once more gets the same reply");

      assert.equal(await client.terminals.close(second.id), true);
      assert.equal(await client.terminals.close(second.id), false);
      assert.equal((await client.terminals.get(second.id))?.status, "cancelled");
      assert.equal(await client.terminals.withdraw(second.id), true);
      assert.equal(await client.terminals.find(second.token), undefined);

      // What isn't there is nothing, or an error that a link handler knows.
      assert.equal(await client.terminals.get("nothing"), undefined);
      assert.equal(await client.terminals.find("nothing"), undefined);
      assert.equal(await client.terminals.close("nothing"), false);
      assert.equal(await client.terminals.withdraw("nothing"), false);
      for (const asked of [client.terminals.read("nothing", ann), client.terminals.act("nothing", act, ann), client.terminals.keepFile("nothing", { type: "text/plain", bytes: new Uint8Array(1) }, ann)]) {
        await assert.rejects(asked, { name: "UnknownTerminalError" });
      }
      assert.equal(await client.terminals.readFile(first.id, "../../foundry.json"), null);
      await assert.rejects(client.terminals.act(first.id, { ...act, acts: [{ act: "dance" }] } as never, ann), /key, revision and acts are required/);
      await assert.rejects(client.terminals.read(first.id, {} as never), /reader is required/);
    } finally {
      await server.close();
    }
  });
});

test("a program that reads only text gets a terminal's link", { timeout: 90_000 }, async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    const { url, close } = await serve(runtime);
    /** A streamed reply, put together again. */
    const read = async (path: string, body: object, piece: (data: any) => string | undefined) => {
      const response = await fetch(`${url}/v1/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "ann", stream: true, ...body }) });
      const sent = [...(await response.text()).matchAll(/^data: (\{.*\})$/gm)].map(([, data]) => JSON.parse(data!));
      return sent.map(piece).join("");
    };
    try {
      // A model that writes bit by bit, and one that gives its reply whole.
      for (const how of ["stream", "say"]) {
        const message = `[[${how} Two are left.\n<terminal>\n${RECEIPT.trim()}\n</terminal>\nTell me by noon.]]`;
        for (const ask of [
          () => read("chat/completions", { messages: [{ role: "user", content: message }] }, (data) => data.choices[0].delta.content),
          () => read("responses", { input: message }, (data) => data.type === "response.output_text.delta" ? data.delta : undefined),
        ]) {
          const text = await ask();
          const [newest] = await runtime.terminals.list({ agentId: "ann" });
          assert.deepEqual(text.split("\n").filter(Boolean).sort(), ["Tell me by noon.", "Two are left.", newest!.url].sort(), `${how}: ${text}`);
        }
      }
    } finally {
      await close();
    }
  });
});

test("an application shows its agents' caches and changes them over HTTP", { timeout: 90_000 }, async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "maya");
    const { client, close, url } = await serve(runtime);
    try {
      const { protocols } = await (await fetch(`${url}/v1/capabilities`)).json() as { readonly protocols: Record<string, unknown> };
      assert.deepEqual([protocols.terminals, protocols.caches], [true, true]);
      assert.deepEqual(await client.caches.list("maya"), []);
      assert.equal(await client.caches.definition("maya", "shop"), undefined);
      const { cache: _cache, ...nameless } = DESIGN;
      assert.deepEqual(await client.caches.define("maya", nameless), await runtime.caches.define("maya", nameless), "a design without a name is refused the same way");
      const defined = await client.caches.define("maya", DESIGN);
      assert.equal(defined.ok, true, JSON.stringify(defined));
      assert.deepEqual(await client.caches.definition("maya", "shop"), await runtime.caches.definition("maya", "shop"));
      assert.deepEqual(await client.caches.list("maya"), await runtime.caches.list("maya"));

      const write = { cache: "shop", key: "first", write: [{ op: "insert", table: "invoices", row: { id: "inv_1", customer: "Ann", total: 40 } }] } as const;
      const written = await client.caches.write("maya", write);
      assert.equal(written.ok && written.revision, 2, JSON.stringify(written));
      assert.equal((await client.caches.write("maya", write) as { readonly repeated?: boolean }).repeated, true);
      const refused = await client.caches.write("maya", { cache: "shop", write: [{ op: "update", table: "invoices", key: { id: "inv_1" }, values: { total: "a lot" } }] } as never);
      assert.equal(refused.ok, false);
      for (const query of [{ cache: "shop", query: "unpaid" }, { cache: "shop", sql: "SELECT count(*) AS invoices FROM invoices" }, { cache: "shop", sql: "SELECT nothing" }]) {
        assert.deepEqual(await client.caches.query("maya", query), await runtime.caches.query("maya", query));
      }

      // A terminal that shows the records follows what the application writes.
      const terminal = await open(runtime, "maya", `
title: Unpaid
rows: { unpaid: { cache: shop, query: unpaid } }
tabs: [{ id: all, label: All, list: { from: unpaid, title: "{{$item.customer}}", detail: "{{$item.total}}" }, buttons: [{ id: done, label: Done }] }]
`);
      await client.caches.write("maya", { cache: "shop", write: [{ op: "insert", table: "invoices", row: { id: "inv_2", customer: "Omar", total: 12 } }] });
      await eventually(async () => (await client.terminals.get(terminal.id))?.rows?.unpaid?.length === 2, "the terminal to show both");

      assert.equal(await client.caches.remove("maya", "shop"), true);
      assert.equal(await client.caches.remove("maya", "shop"), false);
      await assert.rejects(client.caches.define("nobody", DESIGN), /nobody/);
    } finally {
      await close();
    }
  });
});

test("a runtime without terminals or caches says what to add", async () => {
  const runtime = new FoundryRuntime({ rootDir: process.cwd(), agents: [] });
  const server = new FoundryServer(runtime, { port: 0 });
  const { url } = await server.listen();
  const client = createFoundryClient({ baseUrl: url });
  try {
    await assert.rejects(client.terminals.list(), /terminals: \{ url \}/);
    await assert.rejects(client.terminals.get("any"), /terminals: \{ url \}/);
    await assert.rejects(client.caches.list("any"), /caches:/);
  } finally {
    await server.close();
  }
});

test("a link whose runtime is down says so, and nothing about where it is", async () => {
  const failures: unknown[] = [];
  const handle = createTerminalHandler({
    foundry: createFoundryClient({ baseUrl: "http://127.0.0.1:9" }), access: () => ({ access: "full" }), failed: (error) => { failures.push(error); },
  });
  const response = await handle(new Request("https://go.example.com/t/abc"));
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /127\.0\.0\.1/);
  assert.equal(failures.length, 1);
});
