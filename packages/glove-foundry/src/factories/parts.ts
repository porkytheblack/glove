// The project's own code, as a factory points to it: definitions by their
// names, and anything else with `{ from, export }`.

import { readFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, resolve, sep } from "node:path";
import type { FoundryFileDefinitionKind } from "../identity.js";
import { importFile } from "../es-modules.js";
import { bindAgentLocalDefinitions, CONVENTION_FOLDERS, isFactoryFile, type LocalDefinition } from "../discovery.js";
import { asFactory, belongs, type GivenVariables } from "./process-env.js";
import { Registries } from "./registries.js";
import type { From } from "./schema.js";

const KINDS: Readonly<Record<string, string>> = { application: "app", memory: "memory profile", mcp: "MCP server" };
export const called = (kind: FoundryFileDefinitionKind): string => KINDS[kind] ?? kind;

/** Text from a file, which can have places to fill like any text of the factory. */
export class TextFile {
  constructor(readonly text: string) {}
}

/** Where the parts of a factory come from. */
export interface Shelf {
  readonly registries: Registries;
  /** What the factory was given, for its code. */
  readonly given: GivenVariables;
  /** Whether the factory is at the project's root, where there is more than its own. */
  readonly isAtRoot: boolean;
  /** The folder that no path leads out of. A factory of the project can point to all of the project. */
  readonly within?: string;
  /** What it uses of registries, as it is written. */
  readonly taken: Set<string>;
  /** The files of its own code that it uses. */
  readonly code: Set<string>;
  readonly factoryAt: (filePath: string, name: string) => Promise<unknown>;
}

export class Parts {
  private readonly folder: string;
  private own: Promise<ReadonlyArray<LocalDefinition>> | undefined;
  private readonly elsewhere = new Map<string, Promise<ReadonlyArray<LocalDefinition>>>();

  constructor(factoryPath: string, private readonly shelf: Shelf) {
    this.folder = dirname(factoryPath);
  }

  /** The definition with this name in the factory's folder, in the file that a path leads to, or in a registry. */
  async find(ref: string, kinds: ReadonlyArray<FoundryFileDefinitionKind>): Promise<LocalDefinition> {
    if (Registries.isRef(ref)) {
      const found = await this.shelf.registries.find(ref, kinds);
      this.shelf.taken.add(ref);
      return found;
    }
    const isPath = ref.startsWith(".") || isAbsolute(ref);
    const path = isPath ? this.pathTo(ref) : ref;
    const among = (isPath ? await this.around(path) : await this.here()).filter(({ kind }) => kinds.includes(kind));
    const matching = among.filter((one) => isPath ? one.filePath === path : one.id === ref);
    const [found, another] = matching;
    const what = kinds.length > 1 ? "definition" : called(kinds[0]!);
    if (another) throw new Error(`"${ref}" is ${matching.map(({ kind }) => `a${kind === "application" ? "n" : ""} ${called(kind)}`).join(" and ")} here. Write the path to the file of the one you mean.`);
    if (found) {
      this.shelf.code.add(found.filePath);
      return found;
    }
    if (isPath) throw new Error(`There is no ${what} in ${ref}.`);
    throw new Error(`There is no ${what} "${ref}" in this folder. ${among.length ? `There ${among.length > 1 ? "are" : "is"} ${among.map(({ id }) => `"${id}"`).join(", ")}.` : `A definition is in a file named after it, such as ${ref}${FILES[kinds[0]!]}.`}`);
  }

  /** What `{ from, export }` leads to. */
  async value({ from, export: name }: From): Promise<unknown> {
    if (this.shelf.registries.has(from)) throw new Error(`"${from}" is in a registry. Write it by itself, without from.`);
    const path = this.pathTo(from);
    if ([".md", ".txt"].includes(extname(path))) return new TextFile(await readFile(path, "utf8").catch(() => { throw new Error(`There is no file ${from}.`); }));
    if (isFactoryFile(path)) {
      if (!name) throw new Error(`Say which agent of ${from}, with export.`);
      return this.shelf.factoryAt(path, name);
    }
    // What the code refers to by a file's name has to know that name.
    await this.here();
    const module = await asFactory(this.shelf.given, () => importFile<Record<string, unknown>>(path)).catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes(path) ? `There is no file ${from}.` : `${from} can't be loaded: ${error.message}`);
    });
    const value = module[name ?? "default"];
    this.shelf.code.add(path);
    if (value === undefined) throw new Error(name ? `${from} exports no "${name}".` : `${from} has no default export. Say which export it is, with export.`);
    return value;
  }

  private here(): Promise<ReadonlyArray<LocalDefinition>> {
    return this.own ??= this.definitionsIn(this.folder, this.shelf.isAtRoot).then((found) => {
      for (const { value } of found) belongs(value, { given: this.shelf.given, lends: false });
      return found;
    });
  }

  private definitionsIn(folder: string, isPackage = false): Promise<ReadonlyArray<LocalDefinition>> {
    return asFactory(this.shelf.given, () => bindAgentLocalDefinitions(folder, isPackage));
  }

  private pathTo(ref: string): string {
    const path = resolve(this.folder, ref);
    const { within } = this.shelf;
    if (within !== undefined && !path.startsWith(`${within}${sep}`)) throw new Error(`"${ref}" is outside of this factory's folder. One that was added has its own files, and what registries offer, such as host:github.`);
    return path;
  }

  /** The definitions of the folder that a file belongs to: the one that has its `apps`, `tools` and so on. */
  private async around(path: string): Promise<ReadonlyArray<LocalDefinition>> {
    if (path.startsWith(`${this.folder}${sep}`)) {
      const here = await this.here();
      if (!this.shelf.isAtRoot || here.some(({ filePath }) => filePath === path)) return here;
    }
    const steps = dirname(path).split(sep);
    const sorted = Math.max(...CONVENTION_FOLDERS.map((name) => steps.lastIndexOf(name)));
    const folder = sorted > 0 ? steps.slice(0, sorted).join(sep) : dirname(path);
    const found = this.elsewhere.get(folder) ?? this.definitionsIn(folder);
    this.elsewhere.set(folder, found);
    return found;
  }
}

const FILES: Readonly<Record<FoundryFileDefinitionKind, string>> = {
  action: ".action.ts", agent: "/agent.ts", application: ".app.ts", connection: ".connection.ts", event: ".event.ts", layer: ".layer.ts", mcp: ".mcp.ts",
  memory: ".memory.ts", predicate: ".predicate.ts", subscriber: ".subscriber.ts", subscription: ".subscription.ts", tool: ".tool.ts", transmission: ".transmission.ts",
};
