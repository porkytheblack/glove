// The project's own code, as a factory points to it: definitions by their
// names, and anything else with `{ from, export }`.

import { readFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { FoundryFileDefinitionKind } from "../identity.js";
import { bindAgentLocalDefinitions, CONVENTION_FOLDERS, isFactoryFile, type LocalDefinition } from "../discovery.js";
import type { From } from "./schema.js";

const KINDS: Readonly<Record<string, string>> = { application: "app", memory: "memory profile", mcp: "MCP server" };
const called = (kind: FoundryFileDefinitionKind): string => KINDS[kind] ?? kind;

/** Text from a file, which can have places to fill like any text of the factory. */
export class TextFile {
  constructor(readonly text: string) {}
}

export class Parts {
  private readonly folder: string;
  private own: Promise<ReadonlyArray<LocalDefinition>> | undefined;
  private readonly elsewhere = new Map<string, Promise<ReadonlyArray<LocalDefinition>>>();

  constructor(factoryPath: string, private readonly factoryAt: (filePath: string, name: string) => Promise<unknown>) {
    this.folder = dirname(factoryPath);
  }

  /** The definition with this name in the factory's folder, or in the file that a path leads to. */
  async find(ref: string, kinds: ReadonlyArray<FoundryFileDefinitionKind>): Promise<LocalDefinition> {
    const isPath = ref.startsWith(".") || isAbsolute(ref);
    const path = resolve(this.folder, ref);
    const among = (isPath ? await this.around(path) : await this.here()).filter(({ kind }) => kinds.includes(kind));
    const matching = among.filter((one) => isPath ? one.filePath === path : one.id === ref);
    const [found, another] = matching;
    const what = kinds.length > 1 ? "definition" : called(kinds[0]!);
    if (another) throw new Error(`"${ref}" is ${matching.map(({ kind }) => `a${kind === "application" ? "n" : ""} ${called(kind)}`).join(" and ")} here. Write the path to the file of the one you mean.`);
    if (found) return found;
    if (isPath) throw new Error(`There is no ${what} in ${ref}.`);
    throw new Error(`There is no ${what} "${ref}" in this folder. ${among.length ? `There ${among.length > 1 ? "are" : "is"} ${among.map(({ id }) => `"${id}"`).join(", ")}.` : `A definition is in a file named after it, such as ${ref}${FILES[kinds[0]!]}.`}`);
  }

  /** What `{ from, export }` leads to. */
  async value({ from, export: name }: From): Promise<unknown> {
    const path = resolve(this.folder, from);
    if ([".md", ".txt"].includes(extname(path))) return new TextFile(await readFile(path, "utf8").catch(() => { throw new Error(`There is no file ${from}.`); }));
    if (isFactoryFile(path)) {
      if (!name) throw new Error(`Say which agent of ${from}, with export.`);
      return this.factoryAt(path, name);
    }
    // What the code refers to by a file's name has to know that name.
    await this.here();
    const module = await import(pathToFileURL(path).href).catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes(path) ? `There is no file ${from}.` : `${from} can't be loaded: ${error.message}`);
    }) as Record<string, unknown>;
    const value = module[name ?? "default"];
    if (value === undefined) throw new Error(name ? `${from} exports no "${name}".` : `${from} has no default export. Say which export it is, with export.`);
    return value;
  }

  private here(): Promise<ReadonlyArray<LocalDefinition>> {
    return this.own ??= bindAgentLocalDefinitions(this.folder);
  }

  /** The definitions of the folder that a file belongs to: the one that has its `apps`, `tools` and so on. */
  private around(path: string): Promise<ReadonlyArray<LocalDefinition>> {
    if (path.startsWith(`${this.folder}${sep}`)) return this.here();
    const steps = dirname(path).split(sep);
    const sorted = Math.max(...CONVENTION_FOLDERS.map((name) => steps.lastIndexOf(name)));
    const folder = sorted > 0 ? steps.slice(0, sorted).join(sep) : dirname(path);
    const found = this.elsewhere.get(folder) ?? bindAgentLocalDefinitions(folder);
    this.elsewhere.set(folder, found);
    return found;
  }
}

const FILES: Readonly<Record<FoundryFileDefinitionKind, string>> = {
  action: ".action.ts", agent: "/agent.ts", application: ".app.ts", connection: ".connection.ts", event: ".event.ts", layer: ".layer.ts", mcp: ".mcp.ts",
  memory: ".memory.ts", predicate: ".predicate.ts", subscriber: ".subscriber.ts", subscription: ".subscription.ts", tool: ".tool.ts", transmission: ".transmission.ts",
};
