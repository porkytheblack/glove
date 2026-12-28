// The executor on its own, as a real process, spoken to over its channel.

import assert from "node:assert/strict";
import { chmod, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startExecutor, startKeyService, type ChannelEvent, type ExecutorOptions, type ExecutorProcess } from "../src/executor.js";
import { createDeviceKey, createVaultKeys, newRecoveryCode, newSigningKey, sealSave, type ItemLabels, type Keyholder, type Release, type SealedItem, type UnlockedVault } from "../src/keyholder.js";
import { fieldsOf } from "../src/items.js";
import { signAnswer } from "../src/releases.js";
import { markTool, vaultTool } from "../src/tools.js";
import { z } from "zod";
import { temporaryFolder } from "./support/folders.js";
import { startSite } from "./support/site.js";

const handler = (name: string) => new URL(`./support/handlers/${name}.mjs`, import.meta.url);
const send = vaultTool({
  name: "send", description: "Send", inputSchema: z.object({ token: z.string(), mode: z.string().optional(), text: z.string().optional() }),
  accepts: { token: { kinds: ["secret", "login"], destination: "tool" } }, handler: handler("send"),
});

interface World {
  readonly executor: ExecutorProcess;
  readonly events: ChannelEvent[];
  readonly vault: UnlockedVault;
  readonly keyholders: ReadonlyArray<Keyholder>;
  readonly folder: string;
  item(labels: ItemLabels, values: Record<string, string>): Promise<SealedItem>;
  open(tool: string, args: unknown, items: ReadonlyArray<SealedItem>, more?: { uid?: string; ownerStarted?: boolean; task?: string }): Promise<ReadonlyArray<Release>>;
  allow(release: Release, item: SealedItem): Promise<void>;
  run(uid?: string): ReturnType<typeof runCall>;
}

const runCall = (executor: ExecutorProcess, uid: string) => executor.request({ type: "call.run", owner: "jo", uid });
let calls = 0;

async function world(t: TestContext, options: Partial<ExecutorOptions> = {}): Promise<World> {
  const folder = join(await temporaryFolder(t), "executor");
  const executor = await startExecutor({ folder, testing: true, ...options });
  t.after(() => executor.close());
  const events: ChannelEvent[] = [];
  executor.on((event) => events.push(event));
  const { keyholders, vault } = await createVaultKeys(
    "jo", [{ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() }],
    { executors: [executor.publicKey], testing: true },
  );
  const trust = { keyholders: keyholders.map(({ vault_key: _, proof: __, added_at: ___, ...card }) => card), removed: [] };
  let last = "";
  return {
    executor, events, vault, keyholders, folder,
    item: (labels, values) => vault.sealItem({ labels, values }),
    async open(tool, args, items, { uid = `call_${++calls}`, ownerStarted = false, task } = {}) {
      last = uid;
      const { releases } = await executor.request({
        type: "call.open", owner: "jo",
        call: { uid, tool, args, agent: { id: "agt_kara", name: "Kara" }, ownerStarted, ...(task ? { task } : {}) },
        items: Object.fromEntries(items.map((item) => [item.id, { labels: item.labels, fields: fieldsOf(item) }])),
      });
      return releases;
    },
    async allow(release, item) {
      const { answer } = await vault.allow(release, item, { via: "tap" });
      await executor.request({ type: "release.answer", answer, ...trust });
    },
    run: (uid = last) => runCall(executor, uid),
  };
}

const secretFor = (origins: string[], tools: string[] = []): ItemLabels => ({ kind: "secret", title: "Maps", binds: { origins, tools } });

describe("the executor's process", () => {
  it("has an empty environment, reads and writes only what it was given, and starts nothing", async (t) => {
    const probe = vaultTool({
      name: "probe", description: "Probe", inputSchema: z.object({}), accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: handler("probe"),
    });
    const { executor, open, run, folder } = await world(t, { tools: [probe] });
    process.env.MADE_UP_KEY = "made-up-value-in-the-host";
    t.after(() => { delete process.env.MADE_UP_KEY; });
    await open("probe", { outside: new URL("../package.json", import.meta.url).pathname, folder }, []);
    const { reply } = await run();
    assert.ok(reply.ok);
    const { environment, ...tried } = reply.result as Record<string, unknown>;
    // Node puts its own two variables for the message channel there and takes them out again.
    assert.deepEqual(environment, []);
    assert.deepEqual(tried, {
      arguments: [], read: "ERR_ACCESS_DENIED", write: "ERR_ACCESS_DENIED", spawn: "ERR_ACCESS_DENIED", worker: "ERR_ACCESS_DENIED",
      debugger: "ERR_ACCESS_DENIED", report: "ERR_ACCESS_DENIED", snapshot: "ERR_ACCESS_DENIED",
    });
    assert.notEqual(executor.pid, process.pid);
    assert.deepEqual(await readdir(join(folder, "..")), ["executor"]);
    assert.deepEqual(await readdir(folder), ["executor.json"]);
  });

  it("keeps its long-term key in a file for one user, and keeps it across restarts", async (t) => {
    const folder = join(await temporaryFolder(t), "executor");
    const first = await startExecutor({ folder });
    const key = first.publicKey;
    await first.close();
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.equal((await stat(join(folder, "executor.json"))).mode & 0o777, 0o600);
    const second = await startExecutor({ folder });
    t.after(() => second.close());
    assert.equal(second.publicKey, key);
  });

  it("refuses a folder that others can open", async (t) => {
    const folder = await temporaryFolder(t);
    await chmod(folder, 0o755);
    await assert.rejects(startExecutor({ folder }), { code: "not_set_up", message: /chmod 700/ });
  });

  it("says what is wrong with a handler, and never starts without it", async (t) => {
    const folder = join(await temporaryFolder(t), "executor");
    const tool = (name: string, path: string | URL) => vaultTool({ name, description: name, inputSchema: z.object({}), accepts: { a: { kinds: ["secret"], destination: "tool" } }, handler: path });
    await assert.rejects(startExecutor({ folder, tools: [tool("missing", handler("nowhere"))] }), { code: "not_set_up", message: /can't be read/ });
    await assert.rejects(startExecutor({ folder, tools: [tool("relative", "./send.mjs")] }), { code: "not_set_up", message: /full path/ });
    await assert.rejects(startExecutor({ folder, tools: [tool("empty", handler("no-default"))] }), { code: "not_set_up", message: /default export/ });
    await assert.rejects(startExecutor({ folder, tools: [tool("more", handler("needs-more"))] }), { code: "not_set_up", message: /helper\.mjs and may not/ });
    const executor = await startExecutor({ folder, tools: [tool("more", handler("needs-more"))], read: [new URL("./support/shared", import.meta.url).pathname] });
    await executor.close();
    await assert.rejects(executor.request({ type: "executor.hello" }), { code: "executor_unavailable" });
  });

  it("starts again after a crash, with nothing left of what it held", async (t) => {
    const { executor, events, item, open, allow, run } = await world(t, { tools: [send] });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const { boot } = await executor.request({ type: "executor.hello" });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret]);
    process.kill(executor.pid!, "SIGKILL");
    while (!events.some((event) => event.type === "executor.gone")) await sleep(10);
    await assert.rejects(allow(release!, secret), { code: "release_over" });
    await assert.rejects(run(), { code: "release_over" });
    assert.notEqual((await executor.request({ type: "executor.hello" })).boot, boot);
  });
});

describe("one use of one secret", () => {
  it("puts the value in at the last step, and takes every trace of it out of the result", async (t) => {
    const { events, item, open, allow, run } = await world(t, { tools: [send] });
    const value = "made-up/token+5512&x";
    const secret = await item(secretFor([], ["send"]), { value });
    const [release, ...rest] = await open("send", { token: { $vault: secret.id }, mode: "repeat", text: "a plain text" }, [secret]);
    assert.equal(rest.length, 0);
    assert.deepEqual(release!.destination, { kind: "tool", tool: "send" });
    assert.equal(release!.state, "pending");
    await allow(release!, secret);
    const { reply, state } = await run();
    assert.equal(state, "used");
    assert.deepEqual(reply, { ok: true, result: { said: "You sent ‹Maps value›", list: ["‹Maps value›", { "‹Maps value›": 1 }], text: "a plain text" } });
    assert.deepEqual(events, [{ type: "release.settle", release: release!.id, state: "used" }]);

    const [second] = await open("send", { token: { $vaultText: ["Bearer ", { $vault: secret.id }] }, mode: "encode" }, [secret]);
    await allow(second!, secret);
    const encoded = await run();
    assert.ok(encoded.reply.ok);
    const text = JSON.stringify(encoded.reply.result);
    for (const form of [Buffer.from(value).toString("hex"), Buffer.from(value).toString("base64").slice(2, -4), encodeURIComponent(value)]) assert.ok(!text.includes(form), text);
    assert.equal(text.match(/‹Maps value›/g)?.length, 3);
  });

  it("can be used once: not run twice, not answered twice, and not opened again for the same call", async (t) => {
    const { executor, vault, keyholders, item, open, run } = await world(t, { tools: [send] });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret], { uid: "once" });
    await assert.rejects(run(), { code: "release_pending" });
    const { answer } = await vault.allow(release!, secret, { via: "tap" });
    const message = { type: "release.answer", answer, keyholders, removed: [] } as const;
    await executor.request(message);
    await assert.rejects(executor.request(message), { code: "release_over" });
    const [first, second] = await Promise.allSettled([run(), run()]);
    assert.equal(first.status, "fulfilled");
    assert.equal(second.status, "rejected");
    await assert.rejects(run(), { code: "release_over" });
    await assert.rejects(executor.request(message), { code: "release_over" });
    await assert.rejects(open("send", { token: { $vault: secret.id } }, [secret], { uid: "once" }), /made already/);
  });

  it("does not open an answer that was sealed for another destination", async (t) => {
    const { executor, vault, keyholders, events, item, open, run } = await world(t, {
      tools: [send, vaultTool({ name: "send_elsewhere", description: "x", inputSchema: z.object({}), accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: handler("send") })],
    });
    const secret = await item(secretFor([], ["send", "send_elsewhere"]), { value: "made-up-token-5512" });
    const [here] = await open("send", { token: { $vault: secret.id } }, [secret], { uid: "here" });
    const [there] = await open("send_elsewhere", { token: { $vault: secret.id } }, [secret], { uid: "there" });
    const { answer } = await vault.allow(there!, secret, { via: "tap" });
    // Whoever carries the answers could try to use the yes for one place at another. It needs a signature first…
    const moved = { ...answer, release: here!.id };
    await assert.rejects(executor.request({ type: "release.answer", answer: moved, keyholders, removed: [] }), { code: "bad_answer", message: /signature/ });
    // …and even a keyholder that signs the wrong seal gives nothing away: it is bound to the release and to the place.
    const device = await createDeviceKey("Tablet");
    const joined = await vault.addKeyholder({ device });
    const signed = await signAnswer({ id: device.id, key: device.sign }, { release: here!.id, decision: "allow", via: "tap", sealed: answer.sealed! });
    await assert.rejects(executor.request({ type: "release.answer", answer: signed, keyholders: [...keyholders, joined], removed: [] }), { code: "bad_answer", message: /doesn't open/ });
    await assert.rejects(run("here"), { code: "release_pending" });
    assert.deepEqual(events, []);
  });

  it("believes only keyholders that a trusted one vouches for, and forgets a removed one for good", async (t) => {
    const { executor, vault, keyholders, item, open } = await world(t, { tools: [send] });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const { trusted } = await executor.request({ type: "keyholder.note", owner: "jo", keyholders, removed: [] });
    assert.deepEqual([...trusted].sort(), keyholders.map((keyholder) => keyholder.id).sort());

    // A server that was taken over makes a vault of its own for the same owner and answers from it.
    const thief = await createDeviceKey("Thief");
    const other = await createVaultKeys("jo", [{ device: thief }, { recovery: await newRecoveryCode() }], { executors: [executor.publicKey], testing: true });
    const forged = await other.vault.sealItem({ id: secret.id, labels: secret.labels, values: { value: "something the thief wants sent" } });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret]);
    const { answer } = await other.vault.allow(release!, forged, { via: "tap" });
    await assert.rejects(executor.request({ type: "release.answer", answer, keyholders: other.keyholders, removed: [] }), { code: "untrusted_keyholder" });

    const [phone, recovery] = keyholders;
    const good = (await vault.allow(release!, secret, { via: "tap" })).answer;
    await assert.rejects(executor.request({ type: "release.answer", answer: good, keyholders: [recovery!], removed: [phone!.id] }), { code: "untrusted_keyholder" });
    // Listing it again does not bring it back.
    await assert.rejects(executor.request({ type: "release.answer", answer: good, keyholders, removed: [] }), { code: "untrusted_keyholder" });
  });

  it("wipes the key when nobody answers in time", async (t) => {
    const { events, item, open, allow } = await world(t, { tools: [send], windowMs: 150 });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret]);
    assert.ok(Date.parse(release!.expires_at) - Date.now() <= 150);
    while (!events.length) await sleep(10);
    assert.deepEqual(events, [{ type: "release.settle", release: release!.id, state: "expired" }]);
    await assert.rejects(allow(release!, secret), (error: Error & { code?: string }) => ["expired", "release_over"].includes(error.code!));
  });

  it("takes a call back before it is run, and stops one that is running", async (t) => {
    const { executor, item, open, allow, run } = await world(t, { tools: [send], toolTimeoutMs: 400 });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const [closed] = await open("send", { token: { $vault: secret.id } }, [secret], { uid: "closed" });
    await executor.request({ type: "call.close", owner: "jo", uid: "closed" });
    await assert.rejects(allow(closed!, secret), { code: "release_over" });

    for (const [mode, stop, words] of [["hang", true, /stopped/], ["ignore", true, /stopped/], ["ignore", false, /too long/]] as const) {
      const [release] = await open("send", { token: { $vault: secret.id }, mode }, [secret], { uid: `${mode} ${stop}` });
      await allow(release!, secret);
      const running = run();
      if (stop) {
        await sleep(50);
        await executor.request({ type: "call.close", owner: "jo", uid: `${mode} ${stop}` });
      }
      const { reply, state } = await running;
      assert.equal(state, "used");
      assert.ok(!reply.ok && reply.code === "failed" && words.test(reply.message) && /may or may not/.test(reply.message), JSON.stringify(reply));
    }
  });

  it("copes with whatever a handler gives back, and searches its errors", async (t) => {
    const { item, open, allow, run } = await world(t, { tools: [send] });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const outcome = async (mode: string) => {
      const [release] = await open("send", { token: { $vault: secret.id }, mode }, [secret]);
      await allow(release!, secret);
      return (await run()).reply;
    };
    assert.deepEqual(await outcome("throw"), { ok: false, code: "failed", message: 'The call failed. The tool said: "The service refused ‹Maps value› for agt_kara". It may or may not have gone through.' });
    assert.deepEqual(await outcome("pretend"), { ok: false, code: "failed", message: 'The call failed. The tool said: "Not a place for ‹Maps value›". It may or may not have gone through.' });
    assert.match(JSON.stringify(await outcome("large")), /too long to pass on/);
    assert.match(JSON.stringify(await outcome("odd")), /can be passed on/);
    assert.deepEqual(await outcome("nothing"), { ok: true, result: null });
  });

  it("doesn't tell by the limit on a result how long a value is", async (t) => {
    const { item, open, allow, run } = await world(t, { tools: [send] });
    const [short, long] = [await item(secretFor([], ["send"]), { value: "made-up-1" }), await item(secretFor([], ["send"]), { value: "made-up-token-0123456789-abcdefghij" })];
    const outcome = async (secret: SealedItem, less: number) => {
      const [release] = await open("send", { token: { $vault: secret.id }, mode: "pad", text: String(1024 * 1024 - less) }, [secret]);
      await allow(release!, secret);
      return JSON.stringify((await run()).reply);
    };
    const kept: boolean[] = [];
    for (const less of [60, 30, 10]) {
      const reply = await outcome(short, less);
      assert.ok(reply === await outcome(long, less), `${less} letters below the limit`);
      kept.push(reply.includes("xxx"));
    }
    assert.deepEqual(kept, [true, true, false]);
  });

  it("tells the agent only whether it worked when the value is short", async (t) => {
    const { item, open, allow, run } = await world(t, { tools: [send] });
    const pin = await item({ kind: "secret", title: "Door", binds: { origins: [], tools: ["send"] } }, { value: "40412" });
    const outcome = async (mode: string) => {
      const [release] = await open("send", { token: { $vault: pin.id }, mode, text: "the 40412 in here" }, [pin]);
      await allow(release!, pin);
      return (await run()).reply;
    };
    assert.deepEqual(await outcome("repeat"), { ok: true, result: { worked: true } });
    assert.deepEqual(await outcome("throw"), { ok: false, code: "failed", message: "The call failed. It may or may not have gone through." });
  });

  it("makes one release for each value and place, however often the call names it", async (t) => {
    const { item, open } = await world(t, { tools: [send] });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const releases = await open("send", { token: { $vaultText: [{ $vault: secret.id }, ":", { $vault: secret.id, field: "value" }] } }, [secret]);
    assert.equal(releases.length, 1);
  });
});

describe("signing", () => {
  it("gives back the signature and never the key, and tells two signatures of one key apart", async (t) => {
    const two = vaultTool({
      name: "two", description: "Two", inputSchema: z.object({}), handler: handler("two-places"),
      accepts: { one: { kinds: ["key"], destination: "first" }, two: { kinds: ["key"], destination: "second" } },
    });
    const { vault, open, allow, run } = await world(t, { tools: [two] });
    const { privateKey, publicKey } = await newSigningKey();
    const key = await vault.sealItem({ labels: { kind: "key", title: "Deploy", binds: { origins: [], tools: ["two", "glove_vault_sign"] } }, values: { private_key: privateKey } });
    assert.equal(key.labels.publicKey, publicKey);

    const [release] = await open("glove_vault_sign", { key: { $vault: key.id }, data: "release 1.2.3" }, [key]);
    assert.deepEqual(release!.destination, { kind: "sign", tool: "glove_vault_sign", data: Buffer.from("release 1.2.3").toString("base64url") });
    assert.equal(release!.field, "signature");
    await allow(release!, key);
    const { reply } = await run();
    assert.ok(reply.ok);
    const { signature, ...rest } = reply.result as { signature: string };
    assert.deepEqual(rest, { public_key: publicKey, algorithm: "Ed25519", signed_bytes: 13 });
    const verifying = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), "Ed25519", false, ["verify"]);
    assert.ok(await crypto.subtle.verify("Ed25519", verifying, Buffer.from(signature, "base64url"), Buffer.from("release 1.2.3")));

    const releases = await open("two", { one: { $vault: key.id }, first: "a", two: { $vault: key.id }, second: "b" }, [key]);
    assert.equal(releases.length, 2);
    for (const entry of releases) await allow(entry, key);
    const both = (await run()).reply;
    assert.ok(both.ok && (both.result as { same: boolean }).same === false);
  });
});

describe("what is refused before anybody is asked", () => {
  it("answers with the protocol's codes", async (t) => {
    const site = await startSite(t);
    const { item, open } = await world(t, { tools: [send], http: { privateOrigins: [site.origin] } });
    const login = await item({ kind: "login", title: "Airline", username: "jo", binds: { origins: [site.origin], tools: [] } }, { password: "made-up-password" });
    const card = await item({ kind: "card", title: "Visa", binds: { origins: [], tools: [] } }, { number: "4000 0000 0000 0002" });
    const passkey = await item({ kind: "passkey", title: "Passkey", binds: { origins: [site.origin], tools: [] } }, { private_key: "made-up" }).catch(() => undefined);
    const http = (body: unknown, url = site.origin) => ({ url, method: "POST", body });
    const at = (code: string, tool: string, args: unknown, items = [login, card, ...(passkey ? [passkey] : [])]) => assert.rejects(open(tool, args, items), { code }, `${code} ${JSON.stringify(args)}`);

    await at("wrong_destination", "glove_http_request", http({ p: { $vault: login.id } }, "https://airline.example"));
    await at("wrong_destination", "glove_http_request", http({ p: { $vault: login.id } }, `http://localhost:${site.port + 1}`));
    await at("wrong_destination", "send", { token: { $vault: login.id } });
    await at("wrong_field", "glove_http_request", http({ p: { $vault: login.id, field: "totp" } }));
    await at("wrong_field", "glove_vault_sign", { key: { $vault: login.id }, data: "x" });
    await at("not_accepted", "glove_http_request", { url: { $vault: login.id } });
    await at("not_accepted", "nowhere", { a: 1 });
    await at("pay_only", "glove_http_request", http({ n: { $vault: card.id } }));
    await at("pay_only", "glove_http_request", { url: `vault://${card.id}/number` });
    await at("no_such_item", "glove_http_request", http({ p: { $vault: "vlt_0000" } }));
    await at("malformed", "glove_http_request", http({ p: { $vault: login.id, extra: 1 } }));
    await at("malformed", "glove_http_request", { url: "not an address" });
    if (passkey) await at("not_accepted", "glove_http_request", http({ p: { $vault: passkey.id } }));
    assert.equal(site.received.length, 0);
  });

  it("names the server of a tool that isn't the application's own", async (t) => {
    const issue = markTool({ name: "issue", server: "https://mcp.example", accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: handler("send") });
    const { item, open } = await world(t, { tools: [issue] });
    const secret = await item(secretFor([], ["issue"]), { value: "made-up-token-5512" });
    const [release] = await open("issue", { token: { $vault: secret.id } }, [secret]);
    assert.deepEqual(release!.destination, { kind: "tool", tool: "issue", server: "https://mcp.example" });
  });
});

describe("the key service", () => {
  it("opens only for a signed release that somebody allowed, once, and writes it down first", async (t) => {
    const { executor, vault, folder, item, open, run, keyholders } = await world(t, { tools: [send], keyService: true });
    const service = await executor.request({ type: "keyholder.service", owner: "jo" });
    const joined = await vault.addKeyholder({ service });
    const all = [...keyholders, joined];
    const value = "made-up-token-5512";
    const secret = await item(secretFor([], ["send"]), { value });
    const [release] = await open("send", { token: { $vault: secret.id }, mode: "repeat" }, [secret], { ownerStarted: true, task: "tsk_1" });
    const ask = (changes: object) => executor.request({ type: "release.ask", release: release!, item: secret, approval: { by: "jo", via: "terminal" }, vault_key: joined.vault_key, keyholders: all, removed: [], ...changes } as never) as Promise<{ answer: never; grant?: { id: string } }>;

    await assert.rejects(ask({ release: { ...release!, destination: { kind: "tool", tool: "other" } } }), { code: "unknown_executor" });
    await assert.rejects(ask({ release: { ...release!, owner_started: false } }), { code: "unknown_executor" });
    await assert.rejects(ask({ approval: { by: "", via: "terminal" } }), { code: "bad_answer" });
    // Labels changed in the database, so that the item would fit another place.
    await assert.rejects(ask({ item: { ...secret, labels: { ...secret.labels, title: "Something else" } } }), { code: "bad_item" });

    const [again] = await open("send", { token: { $vault: secret.id }, mode: "repeat" }, [secret], { ownerStarted: true, task: "tsk_1" });
    const { answer, grant } = await ask({ release: again!, approval: { by: "jo", via: "terminal", remember: "task" } });
    await assert.rejects(ask({ release: again! }), { code: "release_over" });
    await executor.request({ type: "release.answer", answer, keyholders: all, removed: [] });
    assert.deepEqual((await run()).reply, { ok: true, result: { said: "You sent ‹Maps value›", list: ["‹Maps value›", { "‹Maps value›": 1 }], text: "" } });

    const openings = (await readFile(join(folder, "openings.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, string>);
    assert.deepEqual(openings.map((entry) => [entry.release, entry.item, entry.by]), [[release!.id, secret.id, "jo"], [again!.id, secret.id, "jo"]]);
    assert.ok(grant!.id);

    // The grant answers for the same task and nothing else.
    const [third] = await open("send", { token: { $vault: secret.id } }, [secret], { ownerStarted: true, task: "tsk_1" });
    assert.ok((await ask({ release: third!, approval: { grant } })).answer);
    for (const more of [{ ownerStarted: true, task: "tsk_2" }, { ownerStarted: false, task: "tsk_1" }, { ownerStarted: true }]) {
      const [other] = await open("send", { token: { $vault: secret.id } }, [secret], more);
      await assert.rejects(ask({ release: other!, approval: { grant } }), { code: "bad_grant" }, JSON.stringify(more));
    }

    for (const name of await readdir(folder)) {
      assert.equal((await stat(join(folder, name))).mode & 0o777, 0o600, name);
      assert.ok(!(await readFile(join(folder, name), "utf8")).includes(value), name);
    }
  });

  it("runs as the user it is given, in a folder of that user", async (t) => {
    // Becoming somebody else takes rights that these tests don't have. This shows that the option arrives, and what it checks.
    const folder = join(await temporaryFolder(t), "executor");
    const [uid, gid] = [process.getuid!(), process.getgid!()];
    const executor = await startExecutor({ folder, identity: { uid, gid } });
    t.after(() => executor.close());
    assert.equal((await executor.request({ type: "executor.hello" })).executor, executor.publicKey);
    await assert.rejects(startExecutor({ folder, identity: { uid: uid + 1, gid } }), { code: "not_set_up", message: /belongs to somebody else/ });
  });

  it("opens no vault key that the host made up, so nothing is ever locked with a key the host has", async (t) => {
    const { executor, vault, item, open, keyholders } = await world(t, { tools: [send], keyService: true });
    const service = await executor.request({ type: "keyholder.service", owner: "jo" });
    const joined = await vault.addKeyholder({ service });
    const theirs = await createVaultKeys("jo", [{ device: await createDeviceKey("Host") }, { service }]);
    const labels = secretFor([], ["send"]);
    const save = await sealSave({ labels, values: { value: "made-up-token-5512" } }, service);
    const put = (vault_key: Keyholder["vault_key"], among: ReadonlyArray<Keyholder>) => executor.request({ type: "item.put", owner: "jo", save, version: 1, vault_key, keyholders: among, removed: [] });

    const all = [...keyholders, joined];
    assert.ok((await put(joined.vault_key, all)).id);
    const [host, madeUp] = theirs.keyholders;
    for (const among of [all, [...all, host!], theirs.keyholders]) await assert.rejects(put(madeUp!.vault_key, among), { code: "no_keyholder" });
    await assert.rejects(put({ ...madeUp!.vault_key, by: keyholders[0]!.id } as Keyholder["vault_key"], all), { code: "no_keyholder" });

    const secret = await item(labels, { value: "made-up-token-5512" });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret]);
    const ask = { type: "release.ask", release: release!, item: secret, approval: { by: "jo", via: "terminal" }, vault_key: madeUp!.vault_key, keyholders: all, removed: [] } as const;
    await assert.rejects(executor.request(ask), { code: "no_keyholder" });
  });

  it("runs in a process of its own, for the executors it was told of", async (t) => {
    const { executor, vault, item, open, run, keyholders } = await world(t, { tools: [send] });
    await assert.rejects(executor.request({ type: "keyholder.service", owner: "jo" }), { code: "no_key_service" });
    const folder = join(await temporaryFolder(t), "keys");
    const service = await startKeyService({ folder, executors: [executor.publicKey], testing: true });
    t.after(() => service.close());
    const joined = await vault.addKeyholder({ service: await service.request({ type: "keyholder.service", owner: "jo" }) });
    const secret = await item(secretFor([], ["send"]), { value: "made-up-token-5512" });
    const [release] = await open("send", { token: { $vault: secret.id } }, [secret]);
    const all = { keyholders: [...keyholders, joined], removed: [] };
    const { answer } = await service.request({ type: "release.ask", release: release!, item: secret, approval: { by: "jo", via: "terminal" }, vault_key: joined.vault_key, ...all });
    await executor.request({ type: "release.answer", answer, ...all });
    assert.ok((await run()).reply.ok);
    await assert.rejects(service.request({ type: "call.run", owner: "jo", uid: "x" }), { code: "failed" });
  });

  it("does not start with a damaged key file, and says so without quoting it", async (t) => {
    const folder = join(await temporaryFolder(t), "executor");
    await (await startExecutor({ folder })).close();
    await writeFile(join(folder, "executor.json"), "made-up-private-key-half");
    await assert.rejects(startExecutor({ folder }), (error: Error) => /executor\.json/.test(error.message) && !error.message.includes("made-up"));
  });
});
