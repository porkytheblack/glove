// "Build a factory" on the site grows one project step by step. Whoever
// follows it has to have one that works after every step.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { discoverAgents } from "../../src/discovery.js";

const here = dirname(fileURLToPath(import.meta.url));
const FACTORY = "agents/support/factory.yaml";

type Entries = Readonly<Record<string, unknown>>;
const isEntries = (value: unknown): value is Entries => typeof value === "object" && value !== null && !Array.isArray(value);
const withStep = (file: Entries, step: Entries): Entries =>
  Object.fromEntries([...new Set([...Object.keys(file), ...Object.keys(step)])].map((key) => {
    const [before, added] = [file[key], step[key]];
    return [key, isEntries(before) && isEntries(added) ? withStep(before, added) : added ?? before];
  }));

test("the project works after every step, and is the one that the page ends with", async (t) => {
  const page = await readFile(resolve(here, "../../../site/app/foundry/docs/factories/tutorial/page.tsx"), "utf8");
  const blocks = [...page.matchAll(/<CodeBlock filename="([^"]+)" language="(?:yaml|typescript|markdown)" code=\{`((?:\\.|[^`\\])*)`\} \/>/g)]
    .map(([, name, code]) => ({ name: name!, code: code!.replace(/\\(.)/g, "$1") }));
  const project = await mkdtemp(resolve(here, "../fixtures/tutorial-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const whole = parse(blocks.pop()!.code) as Entries;
  let file: Entries = {};
  let steps = 0;
  for (const { name, code } of blocks) {
    const path = join(project, name);
    await mkdir(dirname(path), { recursive: true });
    if (name !== FACTORY) {
      await writeFile(path, code.replaceAll('from "glove-foundry"', `from ${JSON.stringify(resolve(here, "../../src/index.js"))}`));
      continue;
    }
    file = withStep(file, parse(code) as Entries);
    await writeFile(path, stringify(file));
    steps += 1;
    const agents = await discoverAgents({ agentsDir: join(project, "agents") });
    assert.ok(agents.some(({ route }) => route === "support/desk"), `step ${steps}`);
  }
  assert.equal(steps, 8);
  assert.deepEqual(file, whole);
});
