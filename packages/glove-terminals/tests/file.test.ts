import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FileTemplateStore, FileTerminalFiles, FileTerminalStore } from "../src/file";
import { MemoryTemplateStore, MemoryTerminalStore } from "../src/store";
import { BUSES, owner, stored } from "./helpers";
import { opened, press, request, service, tap } from "./service";
import { storeContract } from "./store-contract";

const folders: string[] = [];
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "glove-terminals-"));
  folders.push(path);
  return path;
}
after(async () => { for (const path of folders) await rm(path, { recursive: true, force: true }); });

storeContract("in memory", () => new MemoryTerminalStore());
storeContract("in a folder", async () => new FileTerminalStore({ directory: join(await folder(), "terminals") }));

describe("terminals in a folder", () => {
  it("can't be reached by a path, and only their owner can read them", async () => {
    const directory = await folder();
    await writeFile(join(directory, "..secret.json"), "{}");
    const store = new FileTerminalStore({ directory });
    for (const id of ["../secret", "..secret", ".", "a/b", "", "x".repeat(200)]) assert.equal(await store.get(id), null, id);
    await assert.rejects(store.create({ ...stored(BUSES), id: "../x" }), /can't be the id/);
    await store.create(stored(BUSES));
    assert.equal((await stat(join(directory, "trm_test.json"))).mode & 0o777, 0o600);
    assert.deepEqual((await store.list()).map((one) => one.id), ["trm_test"]);
  });

  it("see what another store changed", async () => {
    const directory = await folder();
    const [here, there] = [new FileTerminalStore({ directory }), new FileTerminalStore({ directory })];
    await here.create(stored(BUSES));
    assert.equal((await there.list()).length, 1);
    await here.replace({ ...stored(BUSES), revision: 2, status: "cancelled" }, 1);
    assert.equal((await there.list())[0]!.status, "cancelled");
    await here.remove("trm_test");
    assert.deepEqual(await there.list(), []);
  });

  it("go when they ended long ago and the agent knows", async () => {
    const store = new FileTerminalStore({ directory: await folder() });
    const ended = (id: string, days: number, more: object = {}) => store.create({ ...stored(BUSES), id, status: "resolved", ended_at: new Date(Date.now() - days * 86_400_000).toISOString(), ...more });
    await store.create({ ...stored(BUSES), id: "open" });
    await ended("lately", 1);
    await ended("long-ago", 40);
    await ended("untold", 40, { wake: { state: "pending", at: "", attempts: 3 } });
    assert.equal(await store.prune(30), 1);
    assert.deepEqual((await store.list()).map((one) => one.id).sort(), ["lately", "open", "untold"]);
    await assert.rejects(store.prune(0), /a day at least/);
  });

  it("are answered once by two processes that share them", async () => {
    const directory = await folder();
    const { terminals } = service({ store: new FileTerminalStore({ directory }) });
    const terminal = await opened(terminals, BUSES);
    // Each process presses ten times, and says how often it was the one, and how often its agent was woken.
    const press = () => new Promise<{ answered: number; woken: number }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./press.ts", import.meta.url)), directory, terminal.id], { stdio: ["ignore", "pipe", "inherit"] });
      let said = "";
      child.stdout.on("data", (chunk) => { said += chunk; });
      child.on("close", (code) => code === 0 ? resolve(JSON.parse(said)) : reject(new Error(`It ended with ${code}.`)));
    });
    const results = await Promise.all([press(), press()]);
    assert.equal(results.reduce((sum, one) => sum + one.answered, 0), 1);
    assert.equal(results.reduce((sum, one) => sum + one.woken, 0), 1);
    const answered = (await terminals.get(terminal.id))!;
    assert.deepEqual([answered.status, answered.answers.length, answered.wake!.state], ["resolved", 1, "done"]);
    assert.deepEqual((await readdir(directory)).filter((name) => !name.endsWith(".json")), []);
  });

  it("carry a whole question from one process to the next", async () => {
    const directory = await folder();
    const first = service({ store: new FileTerminalStore({ directory }), wake: async () => { throw new Error("no model"); } });
    const terminal = await opened(first.terminals, BUSES);
    await press(first.terminals, terminal, tap("early", "pick", { inputs: { seats: 2 } }));
    await first.terminals.idle();
    first.terminals.stop();
    const second = service({ store: new FileTerminalStore({ directory }) });
    await second.terminals.resume();
    await second.terminals.idle();
    assert.equal(second.woken.length, 1);
    assert.match(second.woken[0]!, /Seats \(seats\): 2/);
    assert.equal((await second.terminals.act(terminal.id, request(terminal, tap("late", "pick")), owner)).outcome, "unchanged");
  });
});

describe("saved templates", () => {
  for (const [name, make] of Object.entries({ memory: async () => new MemoryTemplateStore(), file: async () => new FileTemplateStore(join(await folder(), "templates.json")) })) {
    it(`belong to one agent, and replace the one of the same name (${name})`, async () => {
      const store = await make();
      const invoice = { template: "invoice", document: { title: "One" } };
      await store.put("ada", invoice);
      await store.put("ada", { ...invoice, document: { title: "Two" } });
      await store.put("ada", { ...invoice, template: "receipt" });
      await store.put("__proto__", invoice);
      assert.deepEqual((await store.list("ada")).map((one) => [one.template, (one.document as { title: string }).title]).sort(), [["invoice", "Two"], ["receipt", "One"]]);
      assert.deepEqual((await store.list("__proto__")).length, 1);
      assert.deepEqual(await store.list("constructor"), []);
      assert.equal(await store.remove("ada", "receipt"), true);
      assert.equal(await store.remove("ada", "receipt"), false);
      assert.equal((await store.list("ada")).length, 1);
    });
  }
});

describe("files people give", () => {
  it("are kept as they came, under an id nobody can guess", async () => {
    const directory = await folder();
    const files = new FileTerminalFiles({ directory });
    const bytes = new Uint8Array([0, 255, 10, 13]);
    const id = await files.keep({ name: "Quittung ü.pdf", type: "application/pdf", bytes }, stored(BUSES));
    assert.match(id, /^file_[0-9a-f]{32}$/);
    assert.deepEqual(await new FileTerminalFiles({ directory }).read(id), { name: "Quittung ü.pdf", type: "application/pdf", bytes });
    assert.equal(JSON.parse(await readFile(join(directory, `${id}.json`), "utf8")).terminal, "trm_test");
    for (const wrong of ["../x", `${id}.json`, "file_none", ""]) assert.equal(await files.read(wrong), null, wrong);
    assert.equal(await files.remove(id), true);
    assert.equal(await files.read(id), null);
    assert.deepEqual(await readdir(directory), []);
  });
});
