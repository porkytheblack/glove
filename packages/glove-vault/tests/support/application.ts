// An application made of the README's own programs.

import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { temporaryFolder } from "./folders.js";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The README's blocks that name a file in their first line. */
async function programs(): Promise<ReadonlyMap<string, string>> {
  const readme = await readFile(here("../../README.md"), "utf8");
  return new Map([...readme.matchAll(/^```(?:ts|js)\n(\/\/ ([\w-]+\.(?:ts|js))\n[^]*?)^```$/gm)].map(([, code, name]) => [name!, code!]));
}

/** A folder that holds these programs and finds this package, as an application that installed it would. */
export async function application(t: TestContext, names: ReadonlyArray<string>, own: Readonly<Record<string, string>> = {}): Promise<string> {
  const folder = join(await temporaryFolder(t), "app");
  const modules = join(folder, "node_modules");
  await mkdir(join(modules, "glove-vault"), { recursive: true });
  const { exports: entries } = JSON.parse(await readFile(here("../../package.json"), "utf8")) as { exports: Record<string, { import?: string }> };
  const sources = Object.entries(entries).flatMap(([name, entry]) => entry.import ? [[name, entry.import.replace("./dist/", "./src/").replace(/\.js$/, ".ts")]] : []);
  await writeFile(join(modules, "glove-vault", "package.json"), JSON.stringify({ name: "glove-vault", type: "module", exports: Object.fromEntries(sources) }));
  await symlink(here("../../src"), join(modules, "glove-vault", "src"));
  for (const name of ["glove-core", "zod"]) await symlink(here(`../../node_modules/${name}`), join(modules, name));
  await writeFile(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  const all = await programs();
  for (const name of names) {
    assert.ok(all.has(name), `The README has no ${name}.`);
    await writeFile(join(folder, name), all.get(name)!);
  }
  for (const [name, code] of Object.entries(own)) await writeFile(join(folder, name), code);
  return folder;
}

/** Change one thing in a program, such as an address that only a real application has. */
export async function rewrite(file: string, from: string, to: string): Promise<void> {
  const written = await readFile(file, "utf8");
  assert.equal(written.split(from).length, 2, from);
  await writeFile(file, written.replace(from, () => to));
}
