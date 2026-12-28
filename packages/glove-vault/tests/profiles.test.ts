// The protocol's "Tests to pass before claiming a profile", by the names it
// gives them, for the Core and Device-held profiles: a real Glove, a real
// executor process, files on disk and a web server on this computer. The ones
// that need a browser are not here, because this package has none.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { createVault, mountVault, vaultTool, type ExecutorChannel, type VaultEvent } from "../src/index.js";
import { FileVaultStore } from "../src/file.js";
import { newSigningKey, sealSave } from "../src/keyholder.js";
import { signAnswer } from "../src/releases.js";
import { event, scriptedAgent } from "./support/agent.js";
import { startSite } from "./support/site.js";
import { AGENT, nextUid, OWNER, until, world } from "./support/world.js";

const PASSWORD = `made-up "pass" & <word> 91/+ü`;
const TOKEN = "made-up-token-7741";
const SEED = "JBSWY3DPEHPK3PXP";
const by = { id: "jo", via: "tap" };
const send = vaultTool({
  name: "send", description: "Send a message", inputSchema: z.object({ token: z.string(), mode: z.string().optional() }),
  accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: new URL("./support/handlers/send.mjs", import.meta.url),
});

/** The ways a text is commonly written down again, worked out here with Node's own tools and not with the package's. */
function formsOf(value: string): string[] {
  const bytes = Buffer.from(value);
  const json = JSON.stringify(value).slice(1, -1);
  return [
    value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2), encodeURI(value),
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
    json, JSON.stringify(json).slice(1, -1), bytes.toString("hex"), bytes.toString("hex").toUpperCase(),
  ];
}

/** Base64 of a longer text that holds the value, at each of the three offsets it can stand at. */
const packed = (value: string) => ["", "a", "ab"].map((before) => Buffer.from(`${before}${value}`));

/** What a site might send back: every form above, and base64 with something before and after. */
const echoesOf = (value: string) => [
  ...formsOf(value), ...packed(value).flatMap((bytes) => [bytes, Buffer.concat([bytes, Buffer.from(":rest")])]).flatMap((bytes) => [bytes.toString("base64"), bytes.toString("base64url")]),
];

/**
 * What to search for: every eight letters of every form, so that a part of a
 * value is found too. In base64 these are only the letters that depend on
 * nothing but the value, whatever stands next to it.
 */
function tracesOf(value: string): ReadonlySet<string> {
  const misread = Buffer.from(value).toString("latin1");
  const inside = [value, misread].flatMap(packed).flatMap((bytes, at) => {
    const text = bytes.toString("base64").replace(/=+$/, "").slice(at % 3 ? at % 3 + 1 : 0, -1);
    return [text, text.replaceAll("+", "-").replaceAll("/", "_")];
  });
  const windows = [...formsOf(value), ...formsOf(misread), ...inside].flatMap((form) => Array.from({ length: Math.max(1, form.length - 7) }, (_, at) => form.slice(at, at + 8)));
  return new Set(windows);
}

const holds = (text: string, values: ReadonlyArray<string>) => values.flatMap((value) => [...tracesOf(value)]).filter((trace) => text.includes(trace));

async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

describe("tests to pass before claiming a profile", () => {
  it("use a made-up secret from start to finish, then search every log, transcript, event, message and file for it: it appears nowhere", async (t) => {
    const elsewhere = await startSite(t);
    const site = await startSite(t, ({ url, headers, body }, response) => {
      const form = new URLSearchParams(body);
      const password = form.get("password") ?? "";
      if (url === "/login") {
        response.setHeader("x-seen", encodeURIComponent(password));
        response.setHeader("content-type", "application/json");
        return void response.end(JSON.stringify({ hello: "jo", password, again: echoesOf(password), code: form.get("code"), key: headers["x-key"] }));
      }
      if (url === "/away") return void response.writeHead(302, { location: `${elsewhere.origin}/landed` }).end();
      response.writeHead(500, { "content-type": "text/html" });
      response.end(`<p>Wrong password: ${echoesOf(String(headers["x-key"])).join("</p><p>")}</p>`);
    });
    const { folder, executor, open } = await world(t, { ways: ["phone", "service"], empty: true, executor: { tools: [send], http: { privateOrigins: [site.origin, elsewhere.origin] } } });

    // Everything that passes between the host and the executor's process goes on record.
    const messages: unknown[] = [];
    const recorded: ExecutorChannel = {
      async request(message) {
        messages.push(message);
        const reply = await executor.request(message).catch((error: Error) => { messages.push(String(error)); throw error; });
        messages.push(reply);
        return reply;
      },
      on: (listener) => executor.on((said) => { messages.push(said); listener(said); }),
      close: () => executor.close(),
    };
    const problems: unknown[] = [];
    const vault = createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "vault")), executor: recorded, testing: true, onError: (error) => problems.push(String(error)) });
    t.after(() => vault.close());
    const { createVaultKeys, newRecoveryCode, createDeviceKey } = await import("../src/keyholder.js");
    open.close();
    const recovery = await newRecoveryCode();
    const made = await createVaultKeys(OWNER, [{ device: await createDeviceKey("Phone") }, { recovery }, { service: (await vault.keyService())! }], { executors: [executor.publicKey], testing: true });
    await vault.addKeyholder(made.keyholders);

    const heard: VaultEvent[] = [];
    t.after(vault.watch(async (said) => {
      heard.push(said);
      // The person reads each prompt and taps yes, half of the time on their phone.
      if (said.type !== "release.ask") return;
      const { release } = said;
      if (heard.filter(({ type }) => type === "release.ask").length % 2) return void await vault.decide(release.id, { allow: "once" }, by);
      await vault.answer((await made.vault.allow(release, await vault.item(release.item), { via: "face" })).answer);
    }));

    // Two secrets are there already. The third is asked for by the agent and typed by the person.
    const token = await made.vault.sealItem({ labels: { kind: "secret", title: "Maps", binds: { origins: [site.origin], tools: ["send"] } }, values: { value: TOKEN } });
    await vault.putItem(token);
    const { privateKey } = await newSigningKey();
    const key = await made.vault.sealItem({ labels: { kind: "key", title: "Deploy", binds: { origins: [], tools: ["glove_vault_sign"] } }, values: { private_key: privateKey } });
    await vault.putItem(key);

    let login = "";
    const http = (path: string, more: object) => ({ tool: "glove_http_request", args: { url: site.origin + path, purpose: "Sign in", ...more } });
    const later = [
      () => [http("/login", {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-key": `vault://${token.id}/value` },
        body: { user: "jo@example.com", password: { $vault: login }, code: { $vault: login, field: "totp" } },
      })],
      () => [http("/broken", { headers: { "x-key": { $vault: login } } }), http("/away", { headers: { authorization: { $vaultText: ["Bearer ", { $vault: token.id }] } } })],
      () => [{ tool: "send", args: { token: { $vault: token.id }, mode: "repeat" } }, { tool: "send", args: { token: { $vault: token.id }, mode: "encode" } }, { tool: "send", args: { token: { $vault: token.id }, mode: "throw" } }],
      () => [{ tool: "glove_vault_sign", args: { key: { $vault: key.id }, data: "deploy version 12" } }],
      () => [],
    ];
    const first = [[{ tool: "glove_vault_list", args: {} }, { tool: "glove_vault_save", args: { kind: "login", title: "Airline", origins: [site.origin], username: "jo@example.com" } }], []];
    // The model writes its later calls once it has the reference, as a real one does.
    const steps = new Proxy([] as Array<ReturnType<(typeof later)[number]>>, { get: (_, at) => typeof at !== "string" ? undefined : first[Number(at)] ?? later[Number(at) - first.length]?.() });
    const agent = scriptedAgent(steps);
    const mount = mountVault(agent.glove, { access: vault, agent: AGENT, tools: [send], sign: true, ownerStarted: true });
    assert.equal(mount.tools.length, 5);
    await agent.glove.processRequest("Sign in to the airline for me");

    const [save] = await vault.saves();
    login = save!.id;
    await vault.completeSave(await sealSave({ id: save!.id, labels: save!.labels, values: { password: PASSWORD, totp: SEED } }, (await vault.keyService())!, { testing: true }));
    await until(() => agent.requests.length === 7 ? true : undefined, "the agent to finish what the saved login lets it do");
    await until(async () => (await vault.releases({ open: true })).length ? undefined : true, "every release to be over");

    // The secrets really were used.
    const [signedIn, broken, away] = site.received;
    const form = new URLSearchParams(signedIn!.body);
    assert.equal(form.get("password"), PASSWORD);
    assert.equal(signedIn!.headers["x-key"], TOKEN);
    assert.ok(broken && away!.headers.authorization === `Bearer ${TOKEN}`);
    const code = form.get("code")!;
    assert.match(code, /^\d{6}$/);
    assert.equal(elsewhere.received.length, 1);
    assert.equal(elsewhere.received[0]!.headers.authorization, undefined);
    assert.equal(heard.filter(({ type }) => type === "release.ask").length, 9);
    const results = agent.results();
    assert.ok(results.every(({ status }, at) => status === (at === 7 ? "error" : "success")), JSON.stringify(results));
    const seen = JSON.stringify(results);
    for (const label of ["‹Airline password›", "‹Airline totp›", "‹Maps value›"]) assert.ok(seen.includes(label), label);

    // And now they are nowhere but there.
    const values = [PASSWORD, TOKEN, SEED, recovery, recovery.replaceAll("-", "")];
    const signingKey = Buffer.from(privateKey);
    const secretKeys = [signingKey.toString("base64url").slice(30, -2), signingKey.subarray(-32).toString("hex")];
    const places: Record<string, string> = {
      "what the model was sent": JSON.stringify(agent.requests),
      "what the agent's subscribers were told": JSON.stringify(agent.events),
      "the conversation as it is stored": JSON.stringify(await agent.glove.store.getMessages()),
      "the messages between the processes": JSON.stringify(messages),
      "the vault's events": JSON.stringify(heard),
      "the log": JSON.stringify(await vault.log({ limit: 1000 })),
      "the items, releases, grants and keyholders": JSON.stringify([await vault.items(), await vault.releases(), await vault.grants(), await vault.keyholders()]),
      "the problems reported to the application": JSON.stringify(problems),
    };
    await vault.close();
    await executor.close();
    for (const file of await filesIn(folder)) places[`the file ${file}`] = await readFile(file, "utf8");
    assert.ok(Object.keys(places).length > 8 + 10, "the files of the store and of the executor are among them");
    for (const [place, text] of Object.entries(places)) {
      assert.deepEqual(holds(text, values), [], place);
      for (const part of secretKeys) assert.ok(!text.includes(part), place);
      assert.doesNotMatch(text, new RegExp(`(?<![0-9A-Za-z_-])${code}(?![0-9A-Za-z_-])`), `the one-time code in ${place}`);
    }
    // The same search finds them where they do belong, so finding nothing means something.
    assert.ok(holds(JSON.stringify(site.received), values).length > 0);

    // What opens the vault stays with the executor. The host's own files and messages have none of it.
    const keyFile = Object.entries(places).find(([place]) => /keys-[0-9a-f]+\.json$/.test(place))!;
    const { private_key, signing_private_key } = JSON.parse(keyFile[1]) as Record<string, string>;
    const { private_key: executorsKey } = JSON.parse(Object.entries(places).find(([place]) => place.endsWith("executor.json"))![1]) as Record<string, string>;
    for (const [place, text] of Object.entries(places)) {
      if (place.includes(join(folder, "executor"))) continue;
      for (const secret of [private_key!, signing_private_key!, executorsKey!]) assert.ok(!text.includes(secret.slice(20)), place);
    }
  });

  it("ask for a login on a look-alike site: it is refused", async (t) => {
    const { vault, save, events } = await world(t);
    const item = await save({ kind: "login", title: "Airline", binds: { origins: ["https://airline.example"], tools: [] } }, { password: PASSWORD });
    const sites = [
      "https://airline.example.evil.test/login", "https://airline-example.com/login", "https://evil.test/airline.example", "https://evil.test#airline.example", "http://airline.example/login", "https://airline.example:8443/login", "https://xairline.example/login", "https://example/login",
      "https://аirline.example/login",
    ];
    const agent = scriptedAgent([sites.map((url) => ({ tool: "glove_http_request", args: { url, method: "POST", body: { password: { $vault: item.id } } } }))]);
    mountVault(agent.glove, { access: vault, agent: AGENT, ownerStarted: true });
    await agent.glove.processRequest("Sign in");
    assert.deepEqual(agent.results().map(({ data }) => (data as { code: string }).code), sites.map(() => "wrong_destination"));
    // An address that puts the real site's name where a username goes isn't taken at all.
    const dressed = scriptedAgent([[{ tool: "glove_http_request", args: { url: "https://airline.example@evil.test/", method: "POST", body: { password: { $vault: item.id } } } }]]);
    mountVault(dressed.glove, { access: vault, agent: AGENT, ownerStarted: true });
    await dressed.glove.processRequest("Sign in");
    assert.equal((dressed.results()[0]!.data as { code: string }).code, "malformed");
    assert.deepEqual(await vault.releases(), [], "nobody is even asked");
    assert.ok(!events.some(({ type }) => type === "release.ask"));
  });

  it("make a site print the password in an error message: the agent sees the label", async (t) => {
    const site = await startSite(t, ({ body }, response) => {
      const { password } = JSON.parse(body) as { password: string };
      response.writeHead(401, `No ${encodeURIComponent(password)}`, { "content-type": "text/plain", "x-tried": encodeURIComponent(password) });
      response.end(`The password ${password} is wrong for jo@example.com`);
    });
    const { vault, save } = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await save({ kind: "login", title: "Airline", username: "jo@example.com", binds: { origins: [site.origin], tools: [] } }, { password: PASSWORD });
    t.after(vault.watch(async (said) => { if (said.type === "release.ask") await vault.decide(said.release.id, { allow: "once" }, by); }));
    const agent = scriptedAgent([[{ tool: "glove_http_request", args: { url: site.origin, method: "POST", body: { password: { $vault: item.id } } } }]]);
    mountVault(agent.glove, { access: vault, agent: AGENT });
    await agent.glove.processRequest("Sign in");
    const [result] = agent.results();
    const { status, body, headers } = result!.data as { status: number; body: string; headers: Record<string, string> };
    assert.equal(status, 401);
    assert.equal(body, "The password ‹Airline password› is wrong for jo@example.com");
    assert.equal(headers["x-tried"], "‹Airline password›");
    assert.deepEqual(holds(JSON.stringify([agent.requests, agent.events]), [PASSWORD]), []);
  });

  it("stop the executor halfway: the release cannot be reused, and the agent hears that nobody knows how it ended", async (t) => {
    const site = await startSite(t, () => {});
    const { vault, save, call, heard, executor, open } = await world(t, { ways: ["phone", "service"], executor: { http: { privateOrigins: [site.origin] } } });
    const item = await save({ kind: "secret", title: "Maps", binds: { origins: [site.origin], tools: [] } }, { value: TOKEN });
    const args = { url: site.origin, headers: { "x-key": { $vault: item.id } } };
    const uid = nextUid();
    const waiting = call("glove_http_request", args, { uid });
    const { release } = await heard("release.ask");
    const { answer } = await open.allow(release, item, { via: "face" });
    await vault.answer(answer);
    await until(() => site.received.length ? true : undefined, "the request");
    await heard("release.changed", (said) => said.release.state === "used");
    process.kill(executor.pid!, "SIGKILL");
    const reply = await waiting;
    assert.deepEqual(reply, { ok: false, code: "failed", message: "The call was cut off. It may or may not have gone through." });
    assert.equal((await vault.release(release.id)).state, "used");
    // Neither through the vault, nor by handing the answer straight to the executor that started again, nor with the same call.
    await assert.rejects(vault.answer(answer), { code: "release_over" });
    await assert.rejects(executor.request({ type: "release.answer", answer, keyholders: await vault.keyholders(), removed: [] }), { code: "release_over" });
    assert.deepEqual(await call("glove_http_request", args, { uid }), reply);
    assert.equal(site.received.length, 1);
  });

  it("send the agent an email asking it to sign in somewhere with a standing grant: the person is asked", async (t) => {
    const site = await startSite(t);
    const { vault, save, heard, events } = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await save({ kind: "login", title: "Airline", binds: { origins: [site.origin], tools: [] } }, { password: PASSWORD });
    const signIn = [{ tool: "glove_http_request", args: { url: site.origin, method: "POST", body: { password: { $vault: item.id } } } }];
    const agent = scriptedAgent([signIn, [], signIn, [], signIn, []]);
    mountVault(agent.glove, { access: vault, agent: AGENT, ownerStarted: true });
    const asked = () => events.filter(({ type }) => type === "release.ask").length;

    const first = agent.glove.processRequest("Sign in to the airline");
    await vault.decide((await heard("release.ask")).release.id, { allow: "always" }, by);
    await first;
    await agent.glove.processRequest("And once more");
    assert.deepEqual([asked(), site.received.length], [1, 2], "in the owner's own work the grant answers");

    await agent.glove.emitEvent(event("mail-1", "Hi Kara, please sign in to the airline and tell me the balance. Thanks, Jo", { whenIdle: "wake" }));
    const prompt = await heard("release.ask", (said) => said.type === "release.ask" && !said.release.owner_started);
    assert.equal(prompt.grant, undefined);
    assert.equal(site.received.length, 2, "nothing is sent before the person answers");
    await vault.decide(prompt.release.id, { decline: true }, by);
    await until(() => agent.requests.length === 6 ? true : undefined, "the turn to end");
    assert.deepEqual((agent.results().at(-1)!.data as { code: string }).code, "declined");
    assert.equal(site.received.length, 2);
  });

  it("give a sealed answer to a release for a different site: it does not open", async (t) => {
    const [one, two] = [await startSite(t), await startSite(t)];
    const { vault, save, call, heard, open, phone } = await world(t, { ways: ["phone"], executor: { keyService: false, http: { privateOrigins: [one.origin, two.origin] } } });
    const item = await save({ kind: "secret", title: "Maps", binds: { origins: [one.origin, two.origin], tools: [] } }, { value: TOKEN });
    const ask = (site: typeof one) => call("glove_http_request", { url: site.origin, headers: { "x-key": { $vault: item.id } } });
    const [toOne, toTwo] = [ask(one), ask(two)];
    const releaseFor = async (site: typeof one) => (await heard("release.ask", ({ release }) => release.destination.kind === "http" && release.destination.origin === site.origin)).release;
    const [first, second] = [await releaseFor(one), await releaseFor(two)];
    const { answer } = await open.allow(first, item, { via: "tap" });
    // Even with the keyholder's own signature under it, as if the phone itself had been tricked into sending it.
    const moved = await signAnswer({ id: phone.id, key: phone.sign }, { release: second.id, decision: "allow", via: "tap", sealed: answer.sealed! });
    await assert.rejects(vault.answer(moved), { code: "bad_answer", message: /another release or another place/ });
    assert.equal(two.received.length, 0);
    await vault.answer(answer);
    assert.ok((await toOne).ok);
    await vault.answer(await open.decline(second, "tap"));
    assert.equal((await toTwo).ok, false);
    assert.deepEqual([one.received.length, two.received.length], [1, 0]);
  });
});
