// Factories that somebody adds while Foundry runs, as an image is built from
// the files that it is sent. Each has a folder of its own, with one version of
// its files at a time, and is there again when Foundry starts the next time.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import { discoverFactory, isFactoryFile, type DiscoveredFactory } from "../discovery.js";
import type { FoundryEnvironment } from "./environment.js";
import { FactoryError } from "./problems.js";
import type { Registries } from "./registries.js";

/** Where an application keeps the factories that are added while it runs. */
export interface FoundryApplicationFactories {
  /** The folder for their files and for what they were given. It has to last, and nobody else should read it. */
  readonly folder: string;
  /**
   * Let them bring code. Whoever may add a factory can then run any code as
   * the user Foundry runs as. When left out, a factory is YAML and texts, and
   * everything that it does goes through what registries offer.
   */
  readonly code?: boolean;
}

/** A factory to add, or the next version of one that was added. */
export interface FoundryFactoryUpload {
  /** What it is called, and the folder that it would have in the agents directory: its agents are `name/agent`. */
  readonly name: string;
  /** Its files by their paths, such as `factory.yaml` and `prompts/desk.md`. They are all there is: a file that is left out is gone. */
  readonly files: Readonly<Record<string, string>>;
  /** What it is given for the names in its `env`. One that was added before keeps what it has for the names that are left out. An empty text takes a value away. */
  readonly env?: FoundryEnvironment;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STEP = /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/;
const VERSION = /^[0-9a-f]{8}$/;
const TEXTS = [".yaml", ".yml", ".md", ".txt"];
export const MAX_FILES = 200;
export const MAX_BYTES = 2 * 1024 * 1024;

/** What is remembered of one. It has the values that it was given, so it's for nobody else to read. */
type Kept = { readonly version: string; readonly env: FoundryEnvironment } | { readonly removed: true };

export interface AddedFactory {
  readonly name: string;
  readonly removed?: true;
  readonly factory?: DiscoveredFactory;
  readonly error?: Error;
  /** The directory that its routes are relative to. */
  readonly agentsDir?: string;
  readonly env?: FoundryEnvironment;
}

/** One whose files are there and that can be used, and that nobody relies on yet. */
export interface PreparedFactory {
  readonly factory: DiscoveredFactory;
  readonly agentsDir: string;
  readonly env: FoundryEnvironment;
  /** Make it the version that counts, also after a restart. */
  readonly keep: () => Promise<void>;
  readonly discard: () => Promise<void>;
}

export class AddedFactories {
  private readonly folder: string;
  private readonly code: boolean;
  private readonly modules: string;

  constructor(rootDir: string, { folder, code = false }: FoundryApplicationFactories, private readonly registries: Registries) {
    this.folder = resolve(rootDir, folder);
    this.code = code;
    this.modules = resolve(rootDir, "node_modules");
  }

  /** Those that were added before this start, and what is left of old versions goes. */
  async load(): Promise<ReadonlyArray<AddedFactory>> {
    const found: AddedFactory[] = [];
    for (const name of (await readdir(this.folder).catch(() => [])).filter((one) => NAME.test(one) && one !== "node_modules").sort()) {
      let kept: Kept | undefined;
      try {
        kept = await this.kept(name);
      } catch (cause) {
        found.push({ name, error: new Error(`What was kept of it can't be read. Add it again. ${(cause as Error).message}`) });
      }
      if (!kept) continue;
      if ("removed" in kept) {
        found.push({ name, removed: true });
        continue;
      }
      const { version, env } = kept;
      for (const other of await readdir(join(this.folder, name))) if (VERSION.test(other) && other !== version) await rm(join(this.folder, name, other), { recursive: true, force: true });
      const agentsDir = join(this.folder, name, version);
      try {
        found.push({ name, agentsDir, env, factory: await this.read(name, agentsDir, env) });
      } catch (cause) {
        found.push({ name, agentsDir, env, error: cause as Error });
      }
    }
    return found;
  }

  /** Write down what was sent and read it. Throws a `FactoryError` with everything that is wrong, and leaves nothing behind then. */
  /** `gives` hears what the factory is given before any code of it runs. */
  async prepare({ name, files, env }: FoundryFactoryUpload, gives: (env: FoundryEnvironment) => void = () => {}): Promise<PreparedFactory> {
    this.assertCanBeWritten(name, files);
    // What can't be read is as good as gone.
    const before = await this.kept(name).catch(() => undefined);
    const values = Object.fromEntries(Object.entries({ ...(before && "env" in before ? stillTaken(before.env, files) : {}), ...env }).filter(([, value]) => value !== ""));
    const version = randomUUID().slice(0, 8);
    const agentsDir = join(this.folder, name, version);
    const discard = () => rm(agentsDir, { recursive: true, force: true });
    try {
      for (const [path, text] of Object.entries(files)) {
        const file = join(agentsDir, name, path);
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, text, { mode: 0o600 });
      }
      if (this.code) await this.lendModules();
      gives(values);
      const factory = await this.read(name, agentsDir, values);
      return { factory, agentsDir, env: values, discard, keep: () => this.keep(name, { version, env: values }) };
    } catch (cause) {
      await discard();
      throw cause;
    }
  }

  /** Its files and what it was given go. That there was one stays known, for the agents that it made. */
  async remove(name: string): Promise<void> {
    await this.keep(name, { removed: true });
    for (const entry of await readdir(join(this.folder, name))) if (VERSION.test(entry)) await rm(join(this.folder, name, entry), { recursive: true, force: true });
  }

  private async read(name: string, agentsDir: string, env: FoundryEnvironment): Promise<DiscoveredFactory> {
    const file = ["factory.yaml", "factory.yml"].map((one) => join(agentsDir, name, one)).find((one) => existsSync(one));
    try {
      if (!file) throw new Error("Its files are gone. Add it again.");
      return await discoverFactory(file, {
        agentsDir,
        registries: this.registries,
        contained: true,
        giving: (folder) => ({ env: folder === name ? env : {}, how: (variable) => `Give it one where you add it, with --env ${variable}=… or env: { ${variable}: "…" }` }),
      });
    } catch (cause) {
      // Whoever adds one doesn't need to know where it is kept.
      const short = (text: string) => text.replaceAll(`${agentsDir}${sep}`, "");
      throw new FactoryError(relative(agentsDir, file ?? join(agentsDir, name, "factory.yaml")), cause instanceof FactoryError
        ? cause.problems.map((problem) => ({ ...problem, message: short(problem.message) }))
        : [{ path: "", message: short(cause instanceof Error ? cause.message : String(cause)) }]);
    }
  }

  private assertCanBeWritten(name: string, files: Readonly<Record<string, string>>): void {
    const problems: string[] = [];
    if (!NAME.test(name) || name === "workers" || name === "node_modules") problems.push(`"${name}" can't be the name of a factory. Use letters, digits, - and _, as in support-desk.`);
    const paths = Object.keys(files);
    const isManifest = (path: string) => isFactoryFile(path) && basename(path) === path;
    if (paths.filter(isManifest).length !== 1) problems.push("It takes one factory.yaml, at the top of its files.");
    if (paths.length > MAX_FILES) problems.push(`It has ${paths.length} files, and ${MAX_FILES} are the most that it can have.`);
    if (Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) > MAX_BYTES) problems.push(`Its files are more than ${MAX_BYTES / 1024 / 1024} MB together.`);
    for (const path of paths) {
      const steps = path.split("/");
      if (!steps.every((step) => STEP.test(step)) || steps.includes("node_modules")) problems.push(`"${path}" can't be the path of a file. Write it from the factory's folder on, such as prompts/desk.md.`);
      else if (!isManifest(path) && isFactoryFile(path)) problems.push(`${path} would be another factory. Add it by itself.`);
      else if (!this.code && !TEXTS.includes(extname(path))) problems.push(`${path} is code, or at least no text. This Foundry takes ${TEXTS.join(", ")}. Factories that bring code need factories: { code: true } in its defineApplication.`);
    }
    if (problems.length) throw new FactoryError(NAME.test(name) ? `${name}/factory.yaml` : "This factory", problems.map((message) => ({ path: "", message })));
  }

  /** Code of a folder that isn't in the project finds the packages of the project, and with them the one Foundry that there is. */
  private async lendModules(): Promise<void> {
    const link = join(this.folder, "node_modules");
    if (`${this.folder}${sep}`.startsWith(`${dirname(this.modules)}${sep}`) || existsSync(link) || !existsSync(this.modules)) return;
    await symlink(this.modules, link, "junction");
  }

  private async kept(name: string): Promise<Kept | undefined> {
    const text = await readFile(join(this.folder, name, "current.json"), "utf8").catch(() => undefined);
    return text === undefined ? undefined : JSON.parse(text) as Kept;
  }

  private async keep(name: string, kept: Kept): Promise<void> {
    const file = join(this.folder, name, "current.json");
    const next = `${file}.next`;
    await writeFile(next, JSON.stringify(kept), { mode: 0o600 });
    await rename(next, file);
  }
}

/** What an earlier version was given, without what this one doesn't take any more. */
function stillTaken(env: FoundryEnvironment, files: Readonly<Record<string, string>>): FoundryEnvironment {
  try {
    const { env: taken } = parse(files["factory.yaml"] ?? files["factory.yml"] ?? "") as { env?: object };
    return Object.fromEntries(Object.entries(env).filter(([name]) => taken && Object.hasOwn(taken, name)));
  } catch {
    // What is wrong with the file is said when it's read.
    return env;
  }
}
