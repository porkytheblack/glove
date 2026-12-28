// The README's own programs, taken out of it and run: a person who follows it
// must end up where it says. Only the model, the site and the screens are ours.

import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { application } from "./support/application.js";
import { selfSigned } from "./support/certificate.js";
import { startSite, type Received } from "./support/site.js";

const SECRET = ["made", "up", "shop", "key"].join("-");

interface Running {
  /** Wait until the program has printed this, and answer it. */
  say(after: string, line: string): Promise<void>;
  /** Everything it printed, once it ended well. */
  readonly ended: Promise<string>;
}

function start(t: TestContext, folder: string, program: string, ...args: ReadonlyArray<string>): Running {
  const child: ChildProcess = fork(join(folder, program), args, { cwd: folder, execArgv: ["--import", import.meta.resolve("tsx")], silent: true });
  t.after(() => { child.kill(); });
  let printed = "";
  let read = 0;
  const changes = new Set<() => void>();
  const add = (chunk: Buffer) => { printed += chunk.toString(); for (const change of changes) change(); };
  child.stdout!.on("data", add);
  child.stderr!.on("data", add);
  const ended = new Promise<string>((resolve, reject) => {
    child.once("close", (code) => code === 0 ? resolve(printed) : reject(new Error(`${program} ended with ${code}:\n${printed}`)));
  });
  ended.catch(() => {});
  return {
    ended,
    async say(after, line) {
      const found = new Promise<void>((resolve) => {
        const look = () => {
          const at = printed.indexOf(after, read);
          if (at < 0) return;
          read = at + after.length;
          changes.delete(look);
          resolve();
        };
        changes.add(look);
        look();
      });
      await Promise.race([found, ended.then((all) => { throw new Error(`${program} never said "${after}":\n${all}`); })]);
      child.stdin!.write(`${line}\n`);
    },
  };
}

async function everyFile(folder: string): Promise<string> {
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return (await Promise.all(entries.map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")))).join("\n");
}

/** A model that looks for the item called "Shop key", uses it for one request and repeats what it was told. */
const MODEL = `
import type { ModelAdapter } from "glove-core";
export const model: ModelAdapter = {
  name: "scripted",
  setSystemPrompt() {},
  async prompt({ messages }) {
    const results = messages.at(-1)!.tool_results ?? [];
    const answer = (text: string, tool_name?: string, input_args?: unknown) =>
      ({ messages: [{ sender: "agent" as const, text, ...(tool_name ? { tool_calls: [{ tool_name, input_args, id: "m" + messages.length }] } : {}) }], tokens_in: 0, tokens_out: 0 });
    if (!results.length) return answer("", "glove_vault_list", {});
    const { status, data, message } = results[0]!.result;
    if (results[0]!.tool_name !== "glove_vault_list") return answer("The shop says: " + JSON.stringify(status === "success" ? data : message));
    const [item] = (data as { items: Array<{ id: string }> }).items;
    return answer("", "glove_http_request", { url: process.env.SHOP + "/orders", headers: { authorization: { $vaultText: ["Bearer ", { $vault: item!.id }] } }, purpose: "Look up the last order" });
  },
};
`;

describe("the README", () => {
  it("one person, one computer: set up, save, ask, allow once and for good, and get back in with the code on paper", async (t) => {
    const certificate = selfSigned("127.0.0.1");
    const received: Array<Pick<Received, "url" | "headers">> = [];
    const shop = createServer(certificate, ({ url, headers }, response) => {
      received.push({ url: url!, headers });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ last_order: "a kettle", you_sent: headers.authorization }));
    });
    await new Promise<void>((done) => shop.listen(0, "127.0.0.1", done));
    t.after(() => { shop.close(); shop.closeAllConnections(); });
    const origin = `https://127.0.0.1:${(shop.address() as AddressInfo).port}`;

    const folder = await application(t, ["vault.ts", "setup.ts", "save.ts", "agent.ts", "recover.ts"], { "model.ts": MODEL.replace("process.env.SHOP", JSON.stringify(origin)) });
    // The shop is on this computer and signed its own certificate. The README's reader has a real one.
    const vaultFile = join(folder, "vault.ts");
    const written = await readFile(vaultFile, "utf8");
    const local = written.replace("keyService: true }", `keyService: true, http: { privateOrigins: [${JSON.stringify(origin)}], ca: ${JSON.stringify(certificate.cert)} } }`);
    assert.notEqual(local, written);
    await writeFile(vaultFile, local);

    const setup = await start(t, folder, "setup.ts").ended;
    const code = /^ {2}((?:[0-9A-Z]{4}-){8}[0-9A-Z]{4})$/m.exec(setup)?.[1];
    assert.ok(code, setup);

    const save = start(t, folder, "save.ts");
    await save.say("What is it called? ", "Shop key");
    await save.say("Which site is it for? ", origin);
    await save.say("The secret, which stays hidden while you type: ", SECRET);
    const saved = await save.ended;
    assert.ok(saved.includes(`It works on ${origin} and nowhere else.`), saved);

    const said: string[] = [setup.replace(code, ""), saved];
    const ask = async (reply?: string) => {
      const agent = start(t, folder, "agent.ts", "What did I order last? Use my shop key.");
      if (reply) await agent.say("Allow it? (once / always / no) ", reply);
      const printed = await agent.ended;
      said.push(printed);
      return printed;
    };
    const first = await ask("once");
    assert.ok(first.includes(`Helper wants to use "Shop key" on ${origin}.`) && first.includes("Look up the last order"), first);
    assert.match(first, /The shop says: .*a kettle.*Bearer ‹Shop key value›/);
    assert.deepEqual(received.map(({ url, headers }) => [url, headers.authorization]), [["/orders", `Bearer ${SECRET}`]]);

    assert.match(await ask("no"), /The person said no/);
    assert.match(await ask("always"), /a kettle/);
    const quiet = await ask();
    assert.ok(!quiet.includes("Allow it?") && quiet.includes("a kettle"), quiet);
    assert.equal(received.length, 3);

    // The folder with the keys is lost, and the code on paper is all that is left.
    await rename(join(folder, "private", "executor"), join(folder, "lost"));
    const recover = start(t, folder, "recover.ts");
    await recover.say("Your recovery code: ", code);
    assert.match(await recover.ended, /The new key service can open your vault/);
    // What the lost key service had allowed for good ended with it.
    assert.match(await ask("once"), /a kettle/);
    assert.equal(received.length, 4);

    const everything = `${said.join("\n")}\n${await everyFile(join(folder, "private"))}`;
    for (const secret of [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString("base64").slice(0, -4), Buffer.from(SECRET).toString("hex"), code]) assert.ok(!everything.includes(secret), secret);
  });

  it("keys on the owner's devices: a first device, a second one let in, and the first one taken away", async (t) => {
    const shop = await startSite(t, ({ headers }, response) => void response.end(`hello ${headers["x-password"] as string}`));
    const folder = await application(t, ["server.ts", "route.ts", "device.ts", "devices.ts"], {
      "auth.ts": `
        export async function currentUser(request: Request) { return request.headers.get("authorization") === "jo" ? { id: "jo" } : undefined; }
      `,
      "app.ts": `
        import type { DeviceCard, DeviceKey, DeviceMemory, ReleaseReview } from "glove-vault/keyholder";

        type Kept = { readonly device: DeviceKey } & DeviceMemory;
        /** Which device is in the person's hand, what each remembers, and what its screen showed. */
        export const now = { device: "laptop", said: "once" as "once" | "task" | "always" | "no", card: undefined as DeviceCard | undefined, asked: undefined as DeviceCard | undefined };
        export const shown: Array<{ device: string; what: unknown }> = [];
        const kept = new Map<string, Kept>();
        export const storage = {
          async read() { return kept.get(now.device)!; },
          async write(value: Kept) { kept.set(now.device, value); },
        };
        const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
        export const askToJoin = async (card: DeviceCard) => { now.asked = json(card); return json(now.card!); };
        const show_ = (what: unknown) => { shown.push({ device: now.device, what }); };
        export const show = {
          async recoveryCode(code: string) { show_(code); },
          async prompt(prompt: ReleaseReview) { show_(prompt); return now.said; },
          async sameCode(code: string) { show_(code); return shown.filter((entry) => entry.what === code).length > 0; },
        };
      `,
      "run.ts": `
        import assert from "node:assert/strict";
        import { once } from "node:events";
        import type { VaultCall, VaultEvent } from "glove-vault";
        import { now, shown, storage } from "./app.js";
        import { answerRelease, makeVault, openVault, saveLogin, server } from "./device.js";
        import { join, letIn, removeDevice } from "./devices.js";
        import { executor, vaultOf } from "./server.js";

        const site = process.argv[2]!;
        const vault = vaultOf("jo");
        const asked: Array<Extract<VaultEvent, { type: "release.ask" }>> = [];
        const opened: VaultEvent[] = [];
        const stop = server.watch((event) => { if (event.type === "release.ask") asked.push(event); if (event.type === "open") opened.push(event); }, { open: true });
        while (!opened.length) await new Promise((done) => setTimeout(done, 20));
        let calls = 0;
        const use = async (item: string, answer: (event: (typeof asked)[number]) => Promise<unknown>) => {
          const mark = { version: "0.1", kinds: ["login"], destination: "url" } as const;
          const call: VaultCall = { tool: "glove_http_request", args: { url: site, headers: { "x-password": { $vault: item } } }, marks: { headers: mark }, agent: { id: "helper", name: "Helper" }, ownerStarted: true, uid: "call_" + ++calls };
          const reply = vault.call(call, { waitMs: 60_000 });
          while (!asked.length) await new Promise((done) => setTimeout(done, 20));
          await answer(asked.shift()!);
          return reply;
        };

        const first = await makeVault("jo", "Jo's laptop");
        const oldCode = shown[0]!.what as string;
        await saveLogin(first, "Shop", site, "jo", ${JSON.stringify(SECRET)});
        const [item] = await server.items();

        // Allowed once, and declined.
        const once_ = await use(item!.id, ({ release, grant }) => answerRelease(first, release, grant));
        assert.ok(once_.ok && JSON.stringify(once_.result).includes("hello ‹Shop password›"), JSON.stringify(once_));
        const { agent, title, where } = shown.at(-1)!.what as { agent: string; title: string; where: string };
        assert.deepEqual([agent, title, where], ["Helper", "Shop", site]);
        now.said = "no";
        assert.deepEqual((await use(item!.id, ({ release, grant }) => answerRelease(first, release, grant)) as { code?: string }).code, "declined");

        // Allowed for good on a later visit, and answered without asking from then on.
        now.said = "always";
        const again = await openVault("jo");
        await use(item!.id, ({ release, grant }) => answerRelease(again, release, grant));
        const prompts = shown.length;
        assert.ok((await use(item!.id, ({ release, grant }) => { assert.ok(grant); return answerRelease(again, release, grant); })).ok);
        assert.equal(shown.length, prompts, "nobody was asked");

        // The phone joins. Both screens show the same code.
        const { open: _open, sign: _sign, ...card } = (await storage.read()).device;
        now.card = card;
        now.device = "phone";
        await join("Jo's phone");
        now.device = "laptop";
        await letIn(again, now.asked!);
        const [onPhone, onLaptop] = shown.slice(-2);
        assert.deepEqual([onPhone!.device, onLaptop!.device], ["phone", "laptop"]);
        assert.equal(onPhone!.what, onLaptop!.what);

        // It believes the laptop that let it in, and so the grant the laptop made.
        now.device = "phone";
        const phone = await openVault("jo");
        const before = shown.length;
        assert.ok((await use(item!.id, ({ release, grant }) => answerRelease(phone, release, grant))).ok);
        assert.equal(shown.length, before);

        // The laptop is lost. What it allowed ends with it, and there is a new code to write down.
        const next = await removeDevice(phone, card.id);
        const newCode = shown.at(-1)!.what as string;
        assert.notEqual(newCode, oldCode);
        now.device = "laptop";
        await assert.rejects(openVault("jo"), /removed/);
        now.device = "phone";
        now.said = "once";
        assert.ok((await use(item!.id, ({ release, grant }) => { assert.equal(grant, undefined); return answerRelease(next, release, grant); })).ok);
        assert.ok((await openVault("jo")).keyholder);

        stop();
        await vault.close();
        await executor.close();
        console.log("everything went as the README says");
      `,
    });
    const file = join(folder, "server.ts");
    const written = await readFile(file, "utf8");
    const local = written
      .replace(`folder: "./private/executor" }`, `folder: "./private/executor", testing: true, http: { privateOrigins: [${JSON.stringify(shop.origin)}] } }`)
      .replace("{ owner, store, executor }", "{ owner, store, executor, testing: true }");
    await writeFile(file, local);
    const device = join(folder, "device.ts");
    // The shop here is http://localhost, which a device accepts only in testing.
    const program = await readFile(device, "utf8");
    const testing = program.replace("{ executors });", "{ executors, testing: true });").replace("{ device }, memory)", "{ device }, { ...memory, testing: true })")
      // Its page and its server are one program here.
      .replace(`{ url: "/api/vault" }`, `{ url: "https://app.example/api/vault", fetch: (url, init) => (init.method === "POST" ? POST : GET)(new Request(url, { ...init, headers: { ...init.headers, authorization: "jo" } })) }`)
      .replace(`from "./app.js"`, `from "./app.js";\nimport { GET, POST } from "./route.js"`);
    assert.deepEqual([testing.split("testing: true").length, testing.split("app.example").length], [3, 2]);
    await writeFile(device, testing);

    const printed = await start(t, folder, "run.ts", shop.origin).ended;
    assert.equal(printed.trim(), "everything went as the README says");
    assert.equal(shop.received.length, 5);
    assert.ok(shop.received.every(({ headers }) => headers["x-password"] === SECRET));
    assert.ok(!(await everyFile(join(folder, "private"))).includes(SECRET));
  });

  it("a tool of your own runs in the executor", async (t) => {
    const texts = await startSite(t);
    const folder = await application(t, ["tools.ts", "send-text.js"], {
      "run.ts": `
        import { createVault, MemoryVaultStore, type VaultEvent } from "glove-vault";
        import { startExecutor } from "glove-vault/executor";
        import { createVaultKeys, newRecoveryCode, sealSave } from "glove-vault/keyholder";
        import { sendText } from "./tools.js";
        const executor = await startExecutor({ folder: "./private", keyService: true, tools: [sendText] });
        const vault = createVault({ owner: "jo", store: new MemoryVaultStore(), executor });
        const service = (await vault.keyService())!;
        await vault.addKeyholder((await createVaultKeys("jo", [{ recovery: await newRecoveryCode() }, { service }])).keyholders);
        const labels = { kind: "secret", title: "Texts", binds: { origins: [], tools: ["send_text"] } } as const;
        const item = await vault.completeSave(await sealSave({ labels, values: { value: ${JSON.stringify(SECRET)} } }, service));
        vault.watch((event: VaultEvent) => { if (event.type === "release.ask") return void vault.decide(event.release.id, { allow: "once" }, { id: "jo", via: "tap" }); });
        const reply = await vault.call({ tool: "send_text", args: { token: { $vault: item.id }, to: "+44 7700 900000", text: "hi" }, marks: sendText.marks, agent: { id: "helper" }, ownerStarted: true, uid: "call_1" });
        await executor.close();
        console.log(JSON.stringify(reply));
      `,
    });
    const handler = join(folder, "send-text.js");
    await writeFile(handler, (await readFile(handler, "utf8")).replace("https://texts.example", texts.origin));
    assert.deepEqual(JSON.parse(await start(t, folder, "run.ts").ended), { ok: true, result: { sent: true } });
    assert.deepEqual(texts.received.map(({ url, headers, body }) => [url, headers.authorization, body]), [["/v1/messages", `Bearer ${SECRET}`, JSON.stringify({ to: "+44 7700 900000", text: "hi" })]]);
  });
});
