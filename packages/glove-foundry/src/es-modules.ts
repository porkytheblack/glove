// Foundry is made of ES modules, so the code of a project has to be as well.
// Node goes by the nearest package.json, and what it says when that leaves it
// out leads nobody to the reason.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** What Node and tsx fail with when a CommonJS file asks for Foundry, or is asked for. */
const CODES = ["ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_REQUIRE_CYCLE_MODULE", "ERR_REQUIRE_ESM", "ERR_REQUIRE_ASYNC_MODULE"];

/** What to do so that this file is an ES module. Undefined when it is one already. */
function asModuleWith(filePath: string): string | undefined {
  // .mts and .mjs always are.
  if (!/\.[jt]sx?$/.test(filePath)) return undefined;
  for (let folder = dirname(filePath); ; folder = dirname(folder)) {
    const path = join(folder, "package.json");
    if (existsSync(path)) return (JSON.parse(readFileSync(path, "utf8")) as { type?: string }).type === "module" ? undefined : `Add "type": "module" to ${path}.`;
    if (dirname(folder) === folder) return `Add a package.json with "type": "module" to the project.`;
  }
}

export class NotAnEsModule extends Error {}

/** Load a file of the project. Throws `NotAnEsModule` when that is why it can't be used. */
export async function importFile<T extends object>(filePath: string, query?: Readonly<Record<string, string>>): Promise<T> {
  const url = pathToFileURL(filePath);
  for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
  const refuse = (how: string) => new NotAnEsModule(`${filePath} is loaded as CommonJS, and Foundry takes only ES modules. ${how}`);
  let imported: T & { readonly default?: unknown };
  try {
    imported = await import(url.href) as T;
  } catch (cause) {
    const how = CODES.includes((cause as NodeJS.ErrnoException)?.code ?? "") ? asModuleWith(filePath) : undefined;
    throw how ? refuse(how) : cause;
  }
  // Loaded as CommonJS, what the file exports by default is one step further in.
  const { default: main } = imported;
  const how = typeof main === "object" && main !== null && "default" in main ? asModuleWith(filePath) : undefined;
  if (how) throw refuse(how);
  return imported;
}
