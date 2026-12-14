import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createSandboxAdapter } from "glove-execution";
import { PermissionPolicy } from "../src/index.js";
import { HostWorkbench, workbenchSandboxBackend } from "../src/workbench/index.js";
import { tempProject, tempState } from "./helpers.js";
import { until } from "./wb-helpers.js";

function setup(rules: { allow?: string[]; deny?: string[] } = {}) {
  const root = tempProject({ "src/a.ts": "export const a = 1;\n", ".env": "TOKEN=x\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  const policy = new PermissionPolicy({ mode: "auto", rules });
  const backend = workbenchSandboxBackend(primary, { policy, session: "s1" });
  const adapter = createSandboxAdapter({ backend, sandboxIds: ["primary"], maxSandboxes: 3, cleanup: "destroy-created" });
  const op = (name: string) => {
    const found = adapter.operations.find((operation) => operation.name === name);
    assert.ok(found, `no operation ${name}`);
    return (input: Record<string, unknown>) => found.execute(input);
  };
  return { root, primary, adapter, op };
}

test("the sandbox adapter drives the primary checkout: commands, files and their limits", async (t) => {
  const { root, primary, op } = setup({ deny: ["shell(rm *)"] });
  t.after(() => primary.dispose());
  const started = await op("exec")({ id: "primary", command: "cat src/a.ts; echo done" });
  assert.equal(started.status, "success");
  const runId = (started.data as { id: string }).id;
  let run: { status: string; stdout: string; exitCode: number | null } | undefined;
  assert.ok(await until(async () => {
    run = (await op("command")({ id: "primary", runId })).data as typeof run;
    return run!.status !== "running";
  }));
  assert.equal(run!.status, "completed");
  assert.match(run!.stdout, /export const a = 1;\ndone/);

  const written = await op("writeText")({ id: "primary", path: "src/b.ts", text: "export const b = 2;\n" });
  assert.equal(written.status, "success");
  assert.equal(readFileSync(join(root, "src/b.ts"), "utf8"), "export const b = 2;\n");
  const read = await op("readFile")({ id: "primary", path: "src/b.ts" });
  assert.equal(Buffer.from((read.data as { base64: string }).base64, "base64").toString(), "export const b = 2;\n");
  const listed = (await op("listFiles")({ id: "primary", path: "src" })).data as { entries: Array<{ name: string }> };
  assert.deepEqual(listed.entries.map((entry) => entry.name), ["a.ts", "b.ts"]);

  const denied = await op("exec")({ id: "primary", command: "rm -rf src" });
  assert.equal(denied.status, "error");
  assert.equal((denied.error as { code: string }).code, "forbidden");
  assert.match((denied.error as { message: string }).message, /Denied by rule/);
  const secret = await op("readFile")({ id: "primary", path: ".env" });
  assert.equal((secret.error as { code: string }).code, "forbidden", "default deny rules hold on this path too");
  const escape = await op("readFile")({ id: "primary", path: "../outside" });
  assert.equal((escape.error as { code: string }).code, "forbidden");
  const missing = await op("readFile")({ id: "primary", path: "nope.ts" });
  assert.equal((missing.error as { code: string }).code, "not_found");
  assert.equal((await op("destroy")({ id: "primary" })).status, "error");
});

test("create makes a worktree sandbox; services run in it; destroy removes it", async (t) => {
  const { primary, adapter, op } = setup();
  t.after(() => primary.dispose());
  const created = await op("create")({});
  assert.equal(created.status, "success", JSON.stringify(created));
  const box = created.data as { id: string; root: string };
  assert.ok(existsSync(join(box.root, "src/a.ts")));
  const service = await op("startService")({ id: box.id, options: { name: "web", command: "echo up; sleep 300" } });
  assert.equal(service.status, "success", JSON.stringify(service));
  assert.equal((service.data as { status: string }).status, "running");
  assert.equal(((await op("services")({ id: box.id })).data as unknown[]).length, 1);
  const stopped = await op("stopService")({ id: box.id, serviceId: "web" });
  assert.equal((stopped.data as { status: string }).status, "stopped");
  await adapter.close();
  assert.equal(existsSync(box.root), false, "the created worktree is removed on close");
  assert.deepEqual(await primary.listWorktrees(), []);
});
