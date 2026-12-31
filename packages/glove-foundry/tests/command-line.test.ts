// What somebody sees who starts a project from the command line, when
// something about the project isn't as it should be.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { Effect } from "effect";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { createAgentInstance } from "../src/primitives.js";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
let directory: string;
before(async () => { directory = await mkdtemp(join(tmpdir(), "glove-command-line-")); });
after(() => rm(directory, { recursive: true, force: true }));

const factory = (name = "desk", more = "") => `agents:
  ${name}:
    description: Answers
    model: { provider: mimo, model: mirror }
    systemPrompt: Hi.${more}
`;

async function project(name: string, files: Readonly<Record<string, string>>): Promise<string> {
  const root = join(directory, name);
  for (const [path, text] of Object.entries({ "package.json": JSON.stringify({ type: "module" }), ...files })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

/** What a command says until it ends, or until Foundry is ready and is stopped again. */
async function run(root: string, command: string): Promise<{ readonly code: number | null; readonly said: string }> {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), join(source, "cli.ts"), command, ...(command === "start" ? ["--port", "0"] : [])], {
    cwd: root,
    env: { ...process.env, MIMO_API_KEY: "a-key", MIMO_BASE_URL: "http://127.0.0.1:9" },
  });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => {
    said += String(chunk);
    if (/Runtime: +ready/.test(said)) child.kill("SIGTERM");
  });
  const [code] = await once(child, "close") as [number | null];
  return { code, said };
}

test("agents whose definition was renamed or deleted rest, and Foundry says which", async () => {
  const root = await project("renamed", { "factory.yaml": factory("helper"), "agents/other/factory.yaml": factory("one") });
  const data = new FileFoundryDataAdapter({ file: join(root, ".foundry/data/foundry.json") });
  for (const [id, definitionId] of [...["a", "b", "c", "e"].map((one) => [one, "desk"]), ["f", "other/two"], ["g", "gone/one"], ["h", "helper"]] as [string, string][]) {
    await Effect.runPromise(data.putAgent(createAgentInstance(definitionId, { id })));
  }
  const { said } = await run(root, "start");
  assert.match(said, /Runtime: +ready/);
  assert.match(said, /Nothing in this project makes these any more, so what was made for them rests\. It goes on when there is one with that name again:\n {4}desk: 4 agents \(a, b, c, …\)\n {4}other\/two: 1 agent \(f\)\n {4}gone\/one: 1 agent \(g\)\n\n/);
  assert.doesNotMatch(said, /kept in memory/);
});

test("an application that keeps its agents in memory is told so, unless it asks for that", async () => {
  const application = (more: string) => `import { defineApplication, MemoryFoundryDataAdapter } from ${JSON.stringify(join(source, "index.ts"))};
export default defineApplication({ name: "App", ${more} });`;
  const [forgetful, asked] = await Promise.all([
    project("forgetful", { "factory.yaml": factory(), "foundry.application.ts": application(""), ".foundry/data/foundry.json": "{}" }),
    project("asked", { "factory.yaml": factory(), "foundry.application.ts": application("data: new MemoryFoundryDataAdapter()") }),
  ]);
  const [told, quiet] = await Promise.all([run(forgetful, "start"), run(asked, "start")]);
  assert.match(told.said, /Agents are kept in memory, and are gone when Foundry stops, because the application has no data\. Those in \.foundry\/data\/foundry\.json aren't used\./);
  assert.match(told.said, /data: new FileFoundryDataAdapter\(\{ file: "\.foundry\/data\/foundry\.json" \}\),/);
  assert.match(quiet.said, /Runtime: +ready/);
  assert.doesNotMatch(quiet.said, /kept in memory/);
});

test("without an agent left, Foundry says what is wrong with the factory and nothing else", async () => {
  const { code, said } = await run(await project("broken", { "factory.yaml": factory("desk", "\n    tools: [look]") }), "start");
  assert.equal(code, 1);
  assert.match(said, /^\nFoundry has no agent to run, because the project's factory can't be used:\n {2}line 6, agents\.desk\.tools\[0\]: There is no tool "look" in this folder\..*\n\n$/);
});

test("a project whose code Node reads as CommonJS says what to add", async () => {
  // As the packages of Glove are: there is nothing in it for `require`.
  const esm = { "node_modules/only-esm/package.json": JSON.stringify({ name: "only-esm", type: "module", exports: { ".": { import: "./index.js" } } }), "node_modules/only-esm/index.js": "export const server = {};" };
  const tool = `import { server } from "only-esm";\nexport default { name: "look", description: "Looks", inputSchema: server, async do() { return { status: "success", data: 1 }; } };`;
  const [config, tools] = await Promise.all([
    project("config", { "package.json": "{}", "factory.yaml": factory(), "foundry.config.ts": `import { server } from "only-esm";\nexport default { server };`, ...esm }),
    project("tools", { "package.json": "{}", "factory.yaml": factory("desk", "\n    tools: [look]"), "tools/look.tool.ts": tool, ...esm }),
  ]);
  const add = (path: string, root: string) => `${join(root, path)} is loaded as CommonJS, and Foundry takes only ES modules. Add "type": "module" to ${join(root, "package.json")}.`;
  for (const command of ["check", "start"]) {
    const [ofConfig, ofTools] = await Promise.all([run(config, command), run(tools, command)]);
    assert.deepEqual([ofConfig!.code, ofTools!.code], [1, 1]);
    assert.equal(ofConfig!.said, `\n${add("foundry.config.ts", config)}\n\n`, command);
    assert.ok(ofTools!.said.includes(`agents.desk.tools[0]: ${add("tools/look.tool.ts", tools)}\n`), ofTools!.said);
  }
  // Files that say themselves that they are ES modules are fine.
  await writeFile(join(config, "foundry.config.mts"), `import { server } from "only-esm";\nexport default { server };`);
  await rm(join(config, "foundry.config.ts"));
  assert.equal((await run(config, "check")).code, 0);
});
