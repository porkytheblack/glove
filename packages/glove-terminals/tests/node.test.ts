import assert from "node:assert/strict";
import { createServer, request as send } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createTerminalHandler } from "../src/http";
import { nodeListener } from "../src/node";
import { OBJECT_TYPE, type ActReply, type TerminalObject } from "../src/terminal";
import type { AgentTerminals } from "../src/terminals";
import { BUSES } from "./helpers";
import { opened, request, service, tap } from "./service";

/** A real server on a port of this machine, for as long as the test takes. */
async function serve(test: (site: { url: string; port: number; terminals: AgentTerminals }) => Promise<void>) {
  let port = 0;
  const { terminals } = service({ link: (terminal) => `http://127.0.0.1:${port}/t/${terminal.token}` });
  const server = createServer(nodeListener(createTerminalHandler({ terminals, access: () => ({ access: "full" }), failed: () => undefined })));
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  port = (server.address() as AddressInfo).port;
  try {
    const terminal = await opened(terminals, BUSES);
    await test({ url: `http://127.0.0.1:${port}/t/${terminal.token}`, port, terminals });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

describe("On Node's own server", () => {
  it("a terminal is looked at, answered and followed to its end", async () => {
    await serve(async ({ url }) => {
      const page = await fetch(url);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("referrer-policy"), "no-referrer");
      assert.match(await page.text(), /Which bus\?/);
      const terminal = await (await fetch(url, { headers: { accept: OBJECT_TYPE } })).json() as TerminalObject;

      const stream = await fetch(`${url}/stream`);
      const followed = stream.text();
      const reply = await fetch(terminal.links.acts!, { method: "POST", headers: { "content-type": "application/json", origin: new URL(url).origin }, body: JSON.stringify(request(terminal, tap("early", "pick"))) });
      assert.equal((await reply.json() as ActReply).outcome, "answered");
      const events = (await followed).split("\n\n").filter((one) => one.startsWith("event: terminal"));
      assert.match(events.at(-1)!, /"status":"resolved"/);

      const head = await fetch(url, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    });
  });

  it("somebody who leaves takes their stream with them", async () => {
    await serve(async ({ url, terminals }) => {
      let watched = 0;
      const watch = terminals.watch.bind(terminals);
      terminals.watch = (terminal, listener) => {
        const stop = watch(terminal, listener);
        watched++;
        return () => { watched--; stop(); };
      };
      const gone = new AbortController();
      const stream = await fetch(`${url}/stream`, { signal: gone.signal });
      await stream.body!.getReader().read();
      assert.equal(watched, 1);
      gone.abort();
      for (let wait = 0; watched && wait < 50; wait++) await new Promise((resolve) => { setTimeout(resolve, 20); });
      assert.equal(watched, 0);
    });
  });

  it("an odd address or host asks for nothing else", async () => {
    await serve(async ({ port, url }) => {
      const status = (path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
        send({ host: "127.0.0.1", port, path, headers }, (response) => { response.resume(); resolve(response.statusCode!); }).on("error", reject).end();
      });
      assert.equal(await status("//evil.example/t/x"), 404);
      assert.equal(await status("/"), 404);
      assert.equal(await status(new URL(url).pathname + "?utm=1"), 200);
      assert.equal(await status(new URL(url).pathname, { host: "other.example" }), 200);
      assert.equal(await status("/%00/%ff"), 404);
    });
  });

  it("more than is taken is refused while it is still being sent", async () => {
    await serve(async ({ url }) => {
      const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(256 * 1024)); } });
      const refused = await fetch(`${url}/acts`, { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit).then((response) => response.status, () => "cut off");
      assert.ok(refused === 413 || refused === "cut off", String(refused));
      assert.equal((await fetch(url)).status, 200, "the server goes on");
    });
  });
});
