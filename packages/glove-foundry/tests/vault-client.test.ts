// An application in a process of its own has nothing but the runtime's HTTP
// API, and shows a person their vault over it.

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { VaultEvent } from "glove-vault";
import { createFoundryClient, type FoundryClientAuthorizationAdapter } from "../src/client.js";
import type { FoundryRuntime } from "../src/runtime.js";
import { FoundryServer } from "../src/server.js";
import { ask, eventually, hire, said, withShop } from "./shop.js";
import { asked, keep, openVault, OWNER, request, SECRET, withVault } from "./vault-shop.js";

const PASSWORD = "only-the-application-has-this";
const signed = (password: string): FoundryClientAuthorizationAdapter => ({ identifier: "app", headers: () => ({ authorization: `Bearer ${password}` }) });

/** The runtime's own server, on a port that stays the same when it starts again. It ends with the test. */
async function serve(t: Pick<TestContext, "after">, runtime: FoundryRuntime, port = 0) {
  const server = new FoundryServer(runtime, { port });
  t.after(() => server.close());
  const { url, port: taken } = await server.listen();
  return { url, port: taken, close: () => server.close() };
}

test("an application in its own process shows a person their vault, and passes on what they say", { timeout: 90_000 }, (t) => withVault(t, async ({ start, site }) => {
  const runtime = await start();
  const server = await serve(t, runtime);
  const client = createFoundryClient({ baseUrl: server.url, authorization: signed(PASSWORD) });
  const vault = client.vault(OWNER);
  assert.equal((await (await fetch(`${server.url}/v1/capabilities`, { headers: { authorization: `Bearer ${PASSWORD}` } })).json() as { readonly protocols: { readonly vault: boolean } }).protocols.vault, true);

  const heard: VaultEvent[] = [];
  const stop = vault.watch((event) => { heard.push(event); }, { open: true });
  try {
    await hire(runtime, "ann", { context: { vault: true } });
    const id = await keep(vault, await openVault(client), "Supplier", { origins: [site.origin] });
    assert.deepEqual((await vault.items()).map(({ labels }) => labels.title), ["Supplier"]);
    await eventually(() => heard.some(({ type }) => type === "open"), "the first event");

    const using = ask(runtime, "ann", request(site.origin, id));
    const prompt = await eventually(() => heard.flatMap((event) => event.type === "release.ask" ? event : [])[0], "the prompt");
    assert.deepEqual((prompt.context as { readonly conversationId: string }).conversationId, "ann-chat", "the application finds the chat to show it in");
    await vault.decide(prompt.release.id, { allow: "once" }, { id: "usr_ann", via: "phone" });
    assert.match(String(said(await using)), /stock/);
    assert.deepEqual(site.received, [`Bearer ${SECRET}`]);

    const allowed = (await vault.log()).find(({ what }) => what === "release.allowed");
    assert.deepEqual([allowed?.who, allowed?.how], ["usr_ann", "phone"]);

    // Somebody else's vault is another one.
    assert.deepEqual(await client.vault("usr_omar").items(), []);

    // Whoever doesn't have the application's password gets nowhere near it.
    const stranger = createFoundryClient({ baseUrl: server.url, authorization: signed("a guess") });
    await assert.rejects(stranger.vault(OWNER).releases());
    assert.equal((await fetch(`${server.url}/api/vaults/${OWNER}/items`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);

    // The server stops while the vault is being watched, and a new one goes on where it was.
    const closing = Date.now();
    await server.close();
    assert.ok(Date.now() - closing < 5_000, "nobody has to wait for whoever is watching");
    const opened = heard.filter(({ type }) => type === "open").length;
    await serve(t, runtime, server.port);
    await eventually(() => heard.filter(({ type }) => type === "open").length > opened, "the client to come back");
    const next = ask(runtime, "ann", request(site.origin, id));
    const release = await asked(vault);
    await eventually(() => heard.some((event) => event.type === "release.ask" && event.release.id === release.id), "the next prompt");
    await vault.decide(release.id, { decline: true }, { id: "usr_ann", via: "app" });
    assert.match(String(said(await next)), /declined/);
  } finally {
    stop();
  }
}, { password: PASSWORD }));

test("a vault is served to nobody while anybody may ask", { timeout: 60_000 }, (t) => withVault(t, async ({ start }) => {
  const runtime = await start();
  const { url } = await serve(t, runtime);
  await assert.rejects(createFoundryClient({ baseUrl: url }).vault(OWNER).items(), { name: "VaultError", code: "no_access", message: /requestAuthorization/ });
  assert.equal((await (await fetch(`${url}/v1/capabilities`)).json() as { readonly protocols: { readonly vault: boolean } }).protocols.vault, false);
  assert.deepEqual(await runtime.vault(OWNER).items(), [], "the application's own process always has it");
}));

test("an application without a vault says how to have one", { timeout: 60_000 }, () => withShop(async ({ start }) => {
  const runtime = await start();
  assert.throws(() => runtime.vault(OWNER), /This application has no vault\. Add vault: \{ store: new FileVaultStore\(folder\), executor: \{ folder \} \} to defineApplication\./);
}));
