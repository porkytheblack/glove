/** What `glove foundry dev` starts again for: a run's own process reads the project's files anew, and shared threads and the server's don't. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createFoundryClient } from "../src/client.js";

const source = fileURLToPath(new URL("../src/", import.meta.url));

async function eventually(check: () => boolean | Promise<boolean>, what: () => string): Promise<void> {
  for (const until = Date.now() + 30_000; !await check();) {
    assert.ok(Date.now() < until, what());
    await new Promise((done) => setTimeout(done, 100));
  }
}

for (const [mode, starts] of [["process-per-run", 1], ["single-process", 2]] as const) {
  test(`in ${mode} mode, a run has what was changed beside its agent, after ${starts === 1 ? "no new start" : "a new start"}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "glove-foundry-dev-"));
    const greeting = (text: string) => writeFile(join(root, "lib/greeting.ts"), `export const greeting = ${JSON.stringify(text)};\n`);
    await mkdir(join(root, "agents/greeter"), { recursive: true });
    await mkdir(join(root, "lib"));
    await mkdir(join(root, "notes"));
    await writeFile(join(root, "package.json"), '{ "type": "module" }\n');
    await greeting("hello");
    await writeFile(join(root, "foundry.config.ts"), `export default { execution: { mode: "${mode}", pollIntervalMs: 20 } };\n`);
    await writeFile(join(root, "agents/greeter/agent.ts"), [
      `import { MemoryStore } from ${JSON.stringify(import.meta.resolve("glove-core"))};`,
      `import { defineAgent } from ${JSON.stringify(join(source, "index.ts"))};`,
      'import { greeting } from "../../lib/greeting.js";',
      'export default defineAgent({ description: "Greets", store: ({ conversationId }) => new MemoryStore(conversationId), run: async () => greeting });',
    ].join("\n"));
    let said = "";
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), join(source, "cli.ts"), "dev", "--root", root, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { said += text; });
    const ended = new Promise((done) => child.once("exit", done));
    try {
      const started = () => said.split("Runtime:  ready").length - 1;
      await eventually(() => started() === 1, () => `it to start:\n${said}`);
      const greeted = async () => {
        // Each start has a port of its own.
        const client = createFoundryClient({ baseUrl: said.match(/(?<=Local: +)\S+/g)!.at(-1)! });
        const agent = await client.agent("greeter").create({});
        const run = await client.send(agent.id, (await client.createConversation(agent.id)).id, "hi");
        return (await run.wait({ timeoutMs: 20_000 })).output;
      };
      assert.match(JSON.stringify(await greeted()), /hello/);
      // What agents write is no reason to start again.
      await writeFile(join(root, "notes/today.md"), "written by an agent\n");
      await writeFile(join(root, "notes/data.json"), "{}\n");
      await new Promise((done) => setTimeout(done, 1_000));
      assert.equal(started(), 1);
      await greeting("good evening");
      if (starts === 1) await new Promise((done) => setTimeout(done, 1_500));
      else await eventually(() => started() === starts, () => `it to start again:\n${said}`);
      assert.equal(started(), starts, said);
      assert.match(JSON.stringify(await greeted()), /good evening/);
    } finally {
      child.kill("SIGTERM");
      await ended;
      await rm(root, { recursive: true, force: true });
    }
  });
}
