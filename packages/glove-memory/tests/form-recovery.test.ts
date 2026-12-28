// A form's answers are kept before its effects run. Whatever a process that
// died still owed is done before the next turn, once, and told when it failed.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DisplayManager, Glove, type Message, type ModelAdapter } from "glove-core";
import { z } from "zod";
import { MemorySchema } from "../src/core/schema";
import { InMemoryFormAdapter } from "../src/in-memory/forms";
import { createSqliteMemoryAdapters } from "../src/sqlite";
import { defineForm, FormRegistry, FormRunner, type FormAdapter, type FormDef, type FormExecutor } from "../src/forms";
import { useFormRunner } from "../src/tools/forms";

const memory = () => new InMemoryFormAdapter({ schema: new MemorySchema() });

function visit(onComplete: FormExecutor<any>, { version = 1, ...options }: { version?: number; rerunOnChange?: boolean; migrate?: (old: unknown) => Record<string, unknown> } = {}): FormDef<any> {
  return defineForm({ id: "visit", version, name: "Visit", description: "A visit", ...(options.migrate ? { migrate: options.migrate } : {}) })
    .step("who", { title: "Who" }, (step) => step
      .field("name", { label: "Name", schema: z.string().min(1) })
      .field("note", { label: "Note", schema: z.string().optional() }))
    .onComplete(onComplete, { rerunOnChange: options.rerunOnChange })
    .build();
}

function runnerOf(def: FormDef<any>, adapter: FormAdapter): FormRunner {
  return new FormRunner(adapter, { registry: registryOf(def), subject: "s" });
}

const registryOf = (def: FormDef<any>) => new FormRegistry().register(def.id, { name: def.name, description: def.description, load: () => def });

/** The process dies after the answers are kept, before anything they set off has begun. */
function dieBeforeEffects(adapter: FormAdapter): () => void {
  const record = adapter.recordDispatch.bind(adapter);
  adapter.recordDispatch = async () => { throw new Error("killed"); };
  return () => { adapter.recordDispatch = record; };
}

test("what a complete form still owed is done after a restart, once", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "glove-form-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = () => createSqliteMemoryAdapters({ file: join(directory, "memory.sqlite"), namespace: "n", schema: new MemorySchema() }).forms;
  const done: string[] = [];
  const def = visit(({ values, idempotencyKey }) => { done.push(`${values.name} ${idempotencyKey.split(":").slice(1).join(":")}`); });

  const first = open();
  dieBeforeEffects(first);
  await assert.rejects(runnerOf(def, first).start("visit", { seed: { name: "Ada" } }), /killed/);
  assert.deepEqual(done, []);

  const runner = runnerOf(def, open());
  assert.deepEqual(await runner.recover(), []);
  assert.deepEqual(await runner.recover(), []);
  assert.deepEqual(done, ["Ada form:1"]);
  assert.equal((await runner.status()).complete, true);
});

test("forms that somebody has gone on from are finished as well", async () => {
  const adapter = memory();
  const done: string[] = [];
  const runner = runnerOf(visit(({ values }) => { done.push(String(values.name)); }), adapter);
  const live = dieBeforeEffects(adapter);
  await assert.rejects(runner.start("visit", { seed: { name: "Ada" } }), /killed/);
  live();
  await runner.start("visit");
  await runner.recover();
  assert.deepEqual(done, ["Ada"]);
});

test("an effect that is still running isn't taken for interrupted", async () => {
  const adapter = memory();
  let finish!: () => void;
  let calls = 0;
  const def = visit(() => { calls++; return new Promise<void>((resolve) => { finish = resolve; }); });
  const started = runnerOf(def, adapter).start("visit", { seed: { name: "Ada" } });
  while (!calls) await new Promise((resolve) => setImmediate(resolve));
  await runnerOf(def, adapter).recover();
  assert.equal(calls, 1);
  finish();
  await started;
});

test("a form that waits for somebody is left waiting, and finishes when they have answered", async () => {
  const adapter = memory();
  const done: string[] = [];
  const def = visit(() => { done.push("form"); });
  def.checkpoints.push({ id: "approve", when: (values) => Boolean(values.name), blocking: true, run: () => { done.push("asked"); } });
  const runner = runnerOf(def, adapter);
  const live = dieBeforeEffects(adapter);
  await assert.rejects(runner.start("visit", { seed: { name: "Ada" } }), /killed/);
  live();
  await runner.recover();
  assert.deepEqual(done, []);
  assert.equal((await runner.status()).status, "awaiting");
  await runner.resolveCheckpoint("approve", { ok: true });
  await runner.recover();
  assert.ok(done.includes("form"));
});

test("a newer form finishes what the older one owed, with the answers it can use", async () => {
  const adapter = memory();
  const seen: unknown[] = [];
  const live = dieBeforeEffects(adapter);
  await assert.rejects(runnerOf(visit(() => {}), adapter).start("visit", { seed: { name: "Ada", note: "At noon" } }), /killed/);
  live();
  const newer = visit(({ values }) => { seen.push(values); }, { version: 2, migrate: (old) => ({ ...old as Record<string, unknown>, note: "", gone: 1 }) });
  newer.steps[0]!.fields[1]!.schema = z.string().min(3).optional();
  assert.deepEqual(await runnerOf(newer, adapter).recover(), []);
  assert.deepEqual(seen, [{ name: "Ada" }]);

  const without = visit(() => {}, { version: 3, migrate: (old) => old as Record<string, unknown> });
  delete without.onComplete;
  const again = dieBeforeEffects(adapter);
  await assert.rejects(runnerOf(newer, adapter).start("visit", { seed: { name: "Ben" } }), /killed/);
  again();
  const [failure] = await runnerOf(without, adapter).recover();
  assert.deepEqual([failure!.form, failure!.hookId, failure!.message], ["visit", "form", "The form has no effect form any more."]);
  assert.deepEqual(await runnerOf(without, adapter).recover(), []);
});

test("an answer that changes afterwards runs the effect again, when the form asks for it", async () => {
  const seen: unknown[] = [];
  const record: FormExecutor<any> = ({ values, idempotencyKey }) => { seen.push([values.name, values.note, idempotencyKey.split(":").at(-1)]); };
  const once = runnerOf(visit(record), memory());
  await once.start("visit", { seed: { name: "Ada" } });
  await once.fill({ note: "At noon" });
  assert.deepEqual(seen.splice(0), [["Ada", undefined, "1"]]);

  const follows = runnerOf(visit(record, { rerunOnChange: true }), memory());
  await follows.start("visit", { seed: { name: "Ada" } });
  await follows.fill({ note: "At noon" });
  await follows.fill({ note: "At noon" });
  await follows.revise("name", "Ada L.");
  await follows.undo();
  assert.deepEqual(seen, [["Ada", undefined, "1"], ["Ada", "At noon", "2"], ["Ada L.", "At noon", "3"], ["Ada", "At noon", "4"]]);
});

test("a failure is over when the same effect has gone well since", async () => {
  let works = false;
  const runner = runnerOf(visit(() => works ? undefined : { fail: "There is a visit then." }, { rerunOnChange: true }), memory());
  const { failures } = await runner.start("visit", { seed: { name: "Ada" } });
  assert.deepEqual(failures.map(({ message }) => message), ["There is a visit then."]);
  assert.equal((await runner.status()).failures?.length, 1);
  works = true;
  await runner.revise("name", "Ben");
  assert.equal((await runner.status()).failures, undefined);
});

test("a mounted form finishes what it owes before the turn, and says what failed in that turn only", async () => {
  const adapter = memory();
  const prompts: string[] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt({ messages }) {
      prompts.push(messages.map(({ text }: Message) => text).join("\n"));
      return { messages: [{ sender: "agent", text: "ok" }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const def = visit(() => ({ fail: "There is a visit then." }));
  const live = dieBeforeEffects(adapter);
  await assert.rejects(runnerOf(def, adapter).start("visit", { seed: { name: "Ada" } }), /killed/);
  live();
  const glove = new Glove({ model, displayManager: new DisplayManager(), systemPrompt: "Host", compaction_config: { compaction_instructions: "s" } }).build();
  useFormRunner(glove, adapter, { registry: registryOf(def), subject: "s" });
  await glove.processRequest("Hello");
  await glove.processRequest("And now?");
  assert.match(prompts[0]!, /\[form: visit\] interrupted earlier and finished now, and it failed: form — There is a visit then\./);
  assert.doesNotMatch(prompts[1]!, /interrupted earlier/);
});

test("forms that can't be read don't stop a turn, and what is owed waits", async () => {
  const adapter = memory();
  adapter.findInstances = async () => { throw new Error("locked"); };
  const model: ModelAdapter = { name: "test", setSystemPrompt() {}, async prompt() { return { messages: [{ sender: "agent", text: "ok" }], tokens_in: 0, tokens_out: 0 }; } };
  const glove = new Glove({ model, displayManager: new DisplayManager(), systemPrompt: "Host", compaction_config: { compaction_instructions: "s" } }).build();
  useFormRunner(glove, adapter, { registry: registryOf(visit(() => {})), subject: "s" });
  await glove.processRequest("Hello");
});
