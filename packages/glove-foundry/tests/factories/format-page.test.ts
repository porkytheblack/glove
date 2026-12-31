// "Factory format" on the site and docs/factories.md list every field. Both
// are held against the schema here, and their examples are read.

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { z } from "zod";
import { SECTIONS } from "../../../site/app/foundry/docs/factories/spec/format.js";
import { loadFactory } from "../../src/factories/index.js";
import { factory } from "../../src/factories/schema.js";

const here = dirname(fileURLToPath(import.meta.url));
let folder: string;

// Beside the fixture, so that its files find what they import.
before(async () => {
  const project = await mkdtemp(resolve(here, "../fixtures/factories-page-"));
  folder = join(project, "agents/support");
  await cp(resolve(here, "../fixtures/factories"), project, { recursive: true });
});
after(() => rm(resolve(folder, "../.."), { recursive: true, force: true }));

interface Json { readonly properties?: Record<string, Json>; readonly additionalProperties?: Json | boolean; readonly items?: Json; readonly anyOf?: ReadonlyArray<Json>; readonly allOf?: ReadonlyArray<Json> }

/** The fields of the objects that a value can be, with those of its entries. */
const fieldsOf = (one: Json | undefined): string[] => one === undefined ? [] : [...new Set([...Object.keys(one.properties ?? {}), ...(one.anyOf ?? []).flatMap(fieldsOf), ...fieldsOf(one.items)])].filter((name) => name !== "from" && name !== "export");

const file = z.toJSONSchema(factory, { io: "input", unrepresentable: "any" }) as Json;
const agent = (file.properties!.agents!.additionalProperties as Json).properties!;
const inside = (field: Json) => fieldsOf(field.additionalProperties as Json);
const SCHEMA: Readonly<Record<string, string[]>> = {
  file: Object.keys(file.properties!),
  environment: inside(file.properties!.env!),
  agent: Object.keys(agent),
  installations: fieldsOf(agent.installations),
  skills: fieldsOf(agent.skills),
  subagents: fieldsOf(agent.subagents),
  "durable-subagents": inside(agent.durableSubagents!),
  schedules: fieldsOf(agent.schedules),
  playbooks: fieldsOf(agent.playbooks),
  goals: fieldsOf(agent.goals),
  stages: inside(agent.stages!),
};

test("the page lists every field, and no other", () => {
  for (const [id, fields] of Object.entries(SCHEMA)) {
    const listed = SECTIONS.find((section) => section.id === id)!.fields!.map(([name]) => name);
    assert.deepEqual([...listed].sort(), [...fields].sort(), id);
  }
});

test("docs/factories.md has the same tables", async () => {
  const text = await readFile(resolve(here, "../../docs/factories.md"), "utf8");
  for (const { title, fields = [] } of SECTIONS) {
    assert.ok(text.includes(`\n## ${title}\n`), title);
    for (const [name, , meaning] of fields) assert.ok(text.includes(`| \`${name}\` |`) && text.includes(meaning.replace("[places](#places)", "[places](#places-in-texts)").replace("(/foundry/docs/factories#registries)", "(#registries)")), `${title}: ${name}`);
  }
});

for (const { title, example } of SECTIONS) if (example) test(`the example of "${title}" works`, async () => {
  const yaml = /^(env|agents|models):/.test(example) ? example : `agents:\n  one:\n${example.split("\n").map((line) => `    ${line}`).join("\n")}\n`;
  await writeFile(join(folder, "factory.yaml"), yaml);
  assert.ok((await (await loadFactory(join(folder, "factory.yaml"), yaml.includes("HELPDESK_KEY:") ? { env: { HELPDESK_KEY: "given" } } : {})).agents()).size > 0);
});
