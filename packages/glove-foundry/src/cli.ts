#!/usr/bin/env node

import { watch, type FSWatcher } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import {
  isFoundryApplication,
  type FoundryApplication,
} from "./application.js";
import {
  DEFAULT_FOUNDRY_CONFIG,
  type FoundryConfig,
} from "./config.js";
import { createFoundryClient } from "./client.js";
import { writeGeneratedTypes } from "./codegen.js";
import { checkFactories } from "./check.js";
import { applicationInFiles } from "./default-application.js";
import { loadEnvFile } from "./env.js";
import { CONVENTION_FOLDERS } from "./discovery.js";
import { FactoryError } from "./factories/problems.js";
import { isPath, placesOf } from "./factories/registries.js";
import { FoundryRuntime } from "./runtime.js";
import {
  FOUNDRY_TEMPLATES,
  displayPath,
  scaffoldFoundryProject,
  type FoundryPackageManager,
  type FoundryScaffoldTarget,
  type FoundryTemplateName,
} from "./scaffold.js";
import { FoundryServer } from "./server.js";
import { InitCancelled, installProject, promptInit, useInteractiveInit } from "./init.js";

interface ParsedArgs {
  command?: string;
  positional: string[];
  flags: Record<string, string | boolean>;
  /** What came with each --env. */
  env: string[];
  gloveSyntax: boolean;
}

const HELP = `Glove Foundry — a file-routed runtime for agents

Usage:
  glove foundry init [directory]  Create a Foundry application
  glove foundry dev [options]     Run the development runtime and inspector
  glove foundry start [options]   Run without file watching
  glove foundry check [directory] Read every factory.yaml and say what is wrong
  glove foundry add <folder>      Add a factory to a Foundry that is running, or replace it
  glove foundry remove <name>     Remove a factory that was added

  The bare form still works: glove foundry my-app

Create options:
  --template <name>               travel-concierge (default) or minimal
                                    travel-concierge  a worked example: flights, a
                                                      calendar app, chat transport,
                                                      memory, a schedule, a REPL
                                    minimal           one agent and one tool
  --target <name>                 standalone (default) or nextjs
                                    Detected automatically: a directory holding a
                                    Next.js app gets the nextjs target, which adds
                                    agents under foundry/ and leaves the app alone.
  --package-manager <name>        pnpm, npm, yarn, or bun (detected by lockfile)
  --yes                          Use defaults without interactive prompts
  --no-interactive               Same non-interactive behavior, suitable for CI
  --interactive                  Require an interactive terminal
  --install / --no-install       Install dependencies now / leave installation to you

Run options:
  --root <directory>              Project root (default: current directory)
  --port <number>                 Override the configured port
  --host <address>                Override the configured host
  --no-watch                      Disable agent/config hot restart

Add and remove options:
  --url <address>                 Where Foundry runs (default: FOUNDRY_URL, or
                                  http://127.0.0.1:4141)
  --token <token>                 Sent as its authorization (default: FOUNDRY_TOKEN)
  --name <name>                   What it is called (default: the folder's name)
  --env <NAME=value>              A variable to give it. --env NAME takes the value
                                  that it has here. Repeat it for each one. A factory
                                  that is replaced without any keeps those it has.

Examples:
  glove foundry init my-agents
  glove foundry init my-agents --template minimal
  glove foundry init . --target nextjs     Add agents to the app in this directory
  glove foundry add ./reviewer --env REPO=acme/shop --env STORE_TOKEN
`;

function parseArgs(raw: string[]): ParsedArgs {
  const args = [...raw];
  const gloveSyntax = args[0] === "foundry";
  if (gloveSyntax) args.shift();
  const command = args[0]?.startsWith("--") ? undefined : args[0];
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const env: string[] = [];
  for (let index = command ? 1 : 0; index < args.length; index++) {
    const value = args[index]!;
    if (value.startsWith("--")) {
      const name = value.slice(2);
      if (["yes", "no-interactive", "interactive", "install", "no-install", "help", "no-watch"].includes(name)) {
        flags[name] = true;
        continue;
      }
      const next = args[index + 1];
      if (name === "env" && next) {
        env.push(next);
        index++;
        continue;
      }
      if (next && !next.startsWith("--")) {
        flags[name] = next;
        index++;
      } else {
        flags[name] = true;
      }
    } else {
      positional.push(value);
    }
  }
  return { command, positional, flags, env, gloveSyntax };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function loadConfig(rootDir: string): Promise<FoundryConfig> {
  const candidates = ["foundry.config.ts", "foundry.config.mts", "foundry.config.js", "foundry.config.mjs"];
  for (const candidate of candidates) {
    const path = resolve(rootDir, candidate);
    if (!(await pathExists(path))) continue;
    const url = pathToFileURL(path);
    url.searchParams.set("t", String(Date.now()));
    const imported = (await import(url.href)) as { default?: FoundryConfig };
    if (!imported.default) {
      throw new Error(`${candidate} must have a default export.`);
    }
    return imported.default;
  }
  return {};
}

/** The project's application, and the file that the process of a run loads it from. */
async function loadApplication(
  rootDir: string,
  config: FoundryConfig,
): Promise<{ application: FoundryApplication; applicationFilePath: string }> {
  const relativePath =
    config.applicationFile ?? DEFAULT_FOUNDRY_CONFIG.applicationFile;
  const path = resolve(rootDir, relativePath);
  if (!(await pathExists(path))) {
    const own = fileURLToPath(import.meta.url);
    return { application: applicationInFiles(rootDir), applicationFilePath: resolve(dirname(own), `default-application${extname(own)}`) };
  }
  const url = pathToFileURL(path);
  url.searchParams.set("t", String(Date.now()));
  const imported = (await import(url.href)) as { default?: unknown };
  if (!isFoundryApplication(imported.default)) {
    throw new Error(`${relativePath} must default-export defineApplication(...).`);
  }
  return { application: imported.default, applicationFilePath: path };
}

async function check(parsed: ParsedArgs): Promise<void> {
  const rootDir = resolve(parsed.positional[0] ?? (typeof parsed.flags.root === "string" ? parsed.flags.root : process.cwd()));
  // The project's own code can be TypeScript.
  const unregister = (await import("tsx/esm/api")).register();
  try {
    await loadEnvFile(resolve(rootDir, ".env"));
    await loadEnvFile(resolve(rootDir, ".env.local"));
    const { agentsDir = DEFAULT_FOUNDRY_CONFIG.agentsDir, factories, registries } = await loadConfig(rootDir);
    const { ok, lines } = await checkFactories({ agentsDir: resolve(rootDir, agentsDir), rootDir, factories, registries });
    (ok ? process.stdout : process.stderr).write(`${lines.join("\n")}\n`);
    if (!ok) process.exitCode = 1;
  } finally {
    await unregister();
  }
}

function clientOf({ flags }: ParsedArgs) {
  const token = typeof flags.token === "string" ? flags.token : process.env.FOUNDRY_TOKEN;
  return createFoundryClient({
    baseUrl: typeof flags.url === "string" ? flags.url : process.env.FOUNDRY_URL,
    ...(token ? { authorization: { identifier: "cli", headers: () => ({ authorization: `Bearer ${token}` }) } } : {}),
  });
}

/** The files of a folder by their paths. What begins with a dot, such as .env, stays here. */
async function textsIn(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => { throw new UsageError(`There is no folder ${folder}.`); });
  for (const entry of entries) {
    const path = relative(folder, resolve(entry.parentPath, entry.name)).split(sep);
    if (!entry.isFile() || path.some((step) => step.startsWith(".") || step === "node_modules")) continue;
    try {
      files[path.join("/")] = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(resolve(folder, ...path)));
    } catch {
      throw new UsageError(`${path.join("/")} is no text, and a factory is made of texts.`);
    }
  }
  return files;
}

async function add(parsed: ParsedArgs): Promise<void> {
  const [given, ...more] = parsed.positional;
  if (!given || more.length) throw new UsageError("Say which folder has the factory: glove foundry add <folder>.");
  const folder = resolve(given);
  const env = Object.fromEntries(parsed.env.map((one) => {
    const [name = "", ...value] = one.split("=");
    if (value.length) return [name, value.join("=")];
    if (!process.env[name]) throw new UsageError(`${name} isn't set here. Write --env ${name}=… to give it a value.`);
    return [name, process.env[name]];
  }));
  const factory = await clientOf(parsed).addFactory({
    name: typeof parsed.flags.name === "string" ? parsed.flags.name : basename(folder),
    files: await textsIn(folder),
    ...(parsed.env.length ? { env } : {}),
  });
  process.stdout.write([
    `${factory.name} is running.`,
    `  agents: ${factory.agents.join(", ")}`,
    ...(factory.variables.length ? [`  env: ${factory.variables.map(({ name }) => name).join(", ")}`] : []),
    ...(factory.uses.length ? [`  from registries: ${factory.uses.join(", ")}`] : []),
    "",
  ].join("\n"));
}

async function remove(parsed: ParsedArgs): Promise<void> {
  const [name, ...more] = parsed.positional;
  if (!name || more.length) throw new UsageError("Say which factory: glove foundry remove <name>.");
  await clientOf(parsed).removeFactory(name);
  process.stdout.write(`${name} is removed. The agents that it made rest until one with its name is added again.\n`);
}

async function runWorker(parsed: ParsedArgs): Promise<void> {
  const rootDir = resolve(
    typeof parsed.flags.root === "string" ? parsed.flags.root : process.cwd(),
  );
  await loadEnvFile(resolve(rootDir, ".env"));
  await loadEnvFile(resolve(rootDir, ".env.local"));
  const config = await loadConfig(rootDir);
  const { application, applicationFilePath } = await loadApplication(rootDir, config);
  const agentsDir = resolve(
    rootDir,
    config.agentsDir ?? DEFAULT_FOUNDRY_CONFIG.agentsDir,
  );
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir,
    application,
    applicationFilePath,
    config,
  });
  // Those that are added later aren't part of the project that these types are for.
  await writeGeneratedTypes({
    rootDir,
    agents: runtime.agents,
    manifest: runtime.manifest,
  });
  await runtime.start();
  for (const { name, problems } of runtime.factories()) {
    if (problems) process.stderr.write(`\n  The rest runs, but ${new FactoryError(`factory ${name}`, problems).message}\n`);
  }
  const server = new FoundryServer(runtime, {
    host:
      typeof parsed.flags.host === "string"
        ? parsed.flags.host
        : config.server?.host ?? DEFAULT_FOUNDRY_CONFIG.server.host,
    port:
      typeof parsed.flags.port === "string"
        ? Number(parsed.flags.port)
        : config.server?.port ?? DEFAULT_FOUNDRY_CONFIG.server.port,
    branding: config.branding,
    messageBodyBytes: config.server?.messageBodyBytes,
  });
  const listening = await server.listen();
  await runtime.health();
  process.stdout.write(`\n  Glove Foundry\n\n`);
  process.stdout.write(`  Local:    ${listening.url}\n`);
  process.stdout.write(`  Agents:   ${runtime.agents.length}\n`);
  process.stdout.write(`  Runtime:  ready\n`);
  process.stdout.write(`  Types:    .foundry/routes.d.ts\n\n`);

  let closing = false;
  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close();
    await runtime.stop();
  };
  process.once("SIGTERM", () => void close());
  process.once("SIGINT", () => void close());
}

const isWithin = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** Whether Foundry has to start again when this file changes. `watched` are the folders and files of the project that agents are made of. */
function shouldRestart(rootDir: string, changed: string, watched: ReadonlyArray<string>): boolean {
  if (changed.split(sep).includes("node_modules")) return false;
  return watched.some((one) => isWithin(one, changed))
    || /^foundry\.application\.(?:ts|mts|js|mjs)$/.test(basename(changed))
    || (dirname(changed) === rootDir && /^(?:\.env(?:\.local)?|foundry\.config\.(?:ts|mts|js|mjs)|factory\.ya?ml)$/.test(basename(changed)));
}

/** What agents are made of: the agents directory, the project's own registries, and what a factory at the project's root points to. */
async function watchedIn(rootDir: string): Promise<string[]> {
  // Hot restart has to follow the configured layout, not assume agents/ at the
  // root -- a Next.js project keeps them under foundry/agents.
  const { agentsDir = DEFAULT_FOUNDRY_CONFIG.agentsDir, registries } = await loadConfig(rootDir);
  const folders = [agentsDir, ...placesOf(rootDir, registries).flatMap(({ from }) => isPath(from) ? [from] : [])].map((folder) => resolve(rootDir, folder));
  const texts = await Promise.all(["factory.yaml", "factory.yml"].map((name) => readFile(resolve(rootDir, name), "utf8").catch(() => "")));
  const named = [...texts.join("\n").matchAll(/(?:^|[\s"'])\.\/([^/\s"',}]+)/g)].map(([, name]) => name!);
  // All of the project would be too much to follow, with what is installed there and what the agents write.
  const inRoot = texts.some(Boolean) || folders.includes(rootDir) ? [...CONVENTION_FOLDERS, ...named] : [];
  return [...new Set([...folders.filter((folder) => folder !== rootDir), ...inRoot.map((name) => resolve(rootDir, name))])];
}

async function superviseDev(parsed: ParsedArgs): Promise<void> {
  const rootDir = resolve(
    typeof parsed.flags.root === "string" ? parsed.flags.root : process.cwd(),
  );
  let watched = await watchedIn(rootDir);
  const cliPath = fileURLToPath(import.meta.url);
  const tsxImport = import.meta.resolve("tsx");
  let child: ChildProcess | null = null;
  const watchers = new Map<string, FSWatcher>();
  let restarting = false;
  let stopping = false;
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const workerArgs = [
    "--import",
    tsxImport,
    cliPath,
    "__dev-worker",
    "--root",
    rootDir,
    ...(typeof parsed.flags.port === "string" ? ["--port", parsed.flags.port] : []),
    ...(typeof parsed.flags.host === "string" ? ["--host", parsed.flags.host] : []),
  ];
  const start = (): void => {
    child = spawn(process.execPath, workerArgs, {
      cwd: rootDir,
      env: process.env,
      stdio: "inherit",
    });
    child.once("exit", (code) => {
      child = null;
      if (!stopping && !restarting && code !== 0) {
        process.stderr.write(`Foundry worker exited with code ${code ?? "unknown"}.\n`);
      }
    });
  };
  const restart = (): void => {
    if (stopping || restarting) return;
    restarting = true;
    process.stdout.write("\n  Change detected — restarting Foundry…\n");
    void follow();
    const old = child;
    if (!old) {
      restarting = false;
      start();
      return;
    }
    old.once("exit", () => {
      restarting = false;
      if (!stopping) start();
    });
    old.kill("SIGTERM");
  };

  const onChange = (changed: string): void => {
    if (!shouldRestart(rootDir, changed, watched)) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(restart, 120);
  };
  /** Watch what there is to watch now. A change can add a folder, or name one that nothing was made of before. */
  const follow = async (): Promise<void> => {
    if (parsed.flags["no-watch"]) return;
    // While the config can't be read, the worker says so.
    watched = await watchedIn(rootDir).catch(() => watched);
    try {
      for (const folder of [rootDir, ...watched]) {
        if (stopping || watchers.has(folder) || !await stat(folder).then((found) => found.isDirectory(), () => false)) continue;
        watchers.set(folder, watch(folder, { recursive: folder !== rootDir }, (_event, filename) => onChange(filename ? resolve(folder, filename.toString()) : folder)));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Foundry file watching is unavailable: ${message}\n`);
    }
  };

  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    for (const watcher of watchers.values()) watcher.close();
    if (debounce) clearTimeout(debounce);
    child?.kill("SIGTERM");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  start();
  await follow();
}

async function superviseStart(parsed: ParsedArgs): Promise<void> {
  const rootDir = resolve(
    typeof parsed.flags.root === "string" ? parsed.flags.root : process.cwd(),
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(import.meta.url),
      "__start-worker",
      "--root",
      rootDir,
      ...(typeof parsed.flags.port === "string"
        ? ["--port", parsed.flags.port]
        : []),
      ...(typeof parsed.flags.host === "string"
        ? ["--host", parsed.flags.host]
        : []),
    ],
    {
      cwd: rootDir,
      env: process.env,
      stdio: "inherit",
    },
  );
  const forwardSignal = (signal: NodeJS.Signals): void => {
    if (!child.killed) child.kill(signal);
  };
  const interrupt = (): void => forwardSignal("SIGINT");
  const terminate = (): void => forwardSignal("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", resolveExit);
  });
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", terminate);
  if (exitCode !== 0 && exitCode !== null) {
    throw new Error(`Foundry worker exited with code ${exitCode}.`);
  }
}

/** A mistake in how the command was typed, reported without a stack trace. */
class UsageError extends Error {}

function flagValue<T extends string>(
  parsed: ParsedArgs,
  name: string,
  allowed: ReadonlyArray<T>,
): T | undefined {
  const raw = parsed.flags[name];
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !allowed.includes(raw as T)) {
    throw new UsageError(
      `--${name} must be one of: ${allowed.join(", ")}.` +
        (typeof raw === "string" ? ` Received "${raw}".` : ""),
    );
  }
  return raw as T;
}

async function create(directory: string | undefined, parsed: ParsedArgs): Promise<void> {
  const supported = new Set(["template", "target", "package-manager", "yes", "no-interactive", "interactive", "install", "no-install"]);
  for (const flag of Object.keys(parsed.flags)) if (!supported.has(flag)) throw new UsageError(`Unknown create option --${flag}.`);
  if (parsed.positional.length > 1) throw new UsageError("Provide only one project directory.");
  if (parsed.flags.install && parsed.flags["no-install"]) throw new UsageError("Choose either --install or --no-install.");
  const template = flagValue<FoundryTemplateName>(parsed, "template", FOUNDRY_TEMPLATES);
  const target = flagValue<FoundryScaffoldTarget>(parsed, "target", ["standalone", "nextjs"]);
  const packageManager = flagValue<FoundryPackageManager>(
    parsed,
    "package-manager",
    ["pnpm", "npm", "yarn", "bun"],
  );
  let interactive: boolean;
  try { interactive = useInteractiveInit(parsed.flags, Boolean(process.stdin.isTTY && process.stdout.isTTY)); }
  catch (error) { throw new UsageError(error instanceof Error ? error.message : String(error)); }
  const selected = {
    ...(directory ? { directory } : {}),
    ...(template ? { template } : {}),
    ...(target ? { target } : {}),
    ...(packageManager ? { packageManager } : {}),
    ...(parsed.flags.install ? { install: true } : parsed.flags["no-install"] ? { install: false } : {}),
  };
  const options = interactive ? await promptInit(selected) : { ...selected, directory: directory ?? "glove-foundry-app", install: selected.install ?? false };
  const ui = interactive ? await import("@clack/prompts") : undefined;
  const progress = ui?.spinner();
  progress?.start("Creating your agent application");
  let result;
  try { result = await scaffoldFoundryProject(options); }
  catch (error) { progress?.stop("Project was not created"); throw error; }
  progress?.stop("Project files are ready");
  let installed = false;
  if (options.install) {
    ui?.log.step(`Installing dependencies with ${result.packageManager}`);
    try { await installProject(result.rootDir, result.packageManager); installed = true; }
    catch (error) {
      process.exitCode = 1;
      const message = `Project files are safe. Installation failed: ${error instanceof Error ? error.message : String(error)} Run ${result.packageManager} install in the project to retry.`;
      if (ui) ui.log.warn(message); else process.stderr.write(`${message}\n`);
    }
  }

  const where = displayPath(result.rootDir);
  const pm = result.packageManager;
  const run = (script: string): string =>
    pm === "npm" ? `npm run ${script}` : `${pm} ${script}`;
  const install = pm === "yarn" ? "yarn" : `${pm} install`;

  const lines: string[] = [""];
  if (result.target === "nextjs") {
    lines.push(`  Added Glove Foundry to the app in ${result.rootDir}`);
    lines.push("");
    lines.push(`  Agents:   ${result.agentsDir}/${result.agentRoute}/agent.ts`);
    lines.push(`  Client:   lib/foundry.ts`);
    lines.push(`  Route:    app/api/${result.agentRoute}/route.ts`);
    lines.push(`  Guide:    foundry/README.md`);
    lines.push("");
    lines.push("  Next:");
    if (where !== ".") lines.push(`    cd ${where}`);
    if (!installed) lines.push(`    ${install}`);
    lines.push(`    ${run("foundry:dev")}      # runtime + inspector on :4141`);
    lines.push(`    ${run("dev")}              # your Next.js app`);
  } else {
    lines.push(`  Created a Glove Foundry app in ${result.rootDir}`);
    lines.push("");
    lines.push(`  Template: ${result.template}`);
    lines.push(`  Agent:    ${result.agentsDir}/${result.agentRoute}/agent.ts`);
    lines.push(`  Guide:    README.md`);
    lines.push("");
    lines.push("  Next:");
    if (where !== ".") lines.push(`    cd ${where}`);
    lines.push("    cp .env.example .env.local");
    if (!installed) lines.push(`    ${install}`);
    lines.push(`    ${run("dev")}`);
    lines.push("");
    lines.push("  Then open http://127.0.0.1:4141 and press Start a run.");
    if (result.template === "travel-concierge") {
      lines.push("  It works without an API key — a demo model answers until you set one.");
    }
  }
  if (!result.versions.resolved) {
    lines.push("");
    lines.push("  Note: some Glove versions came from built-in defaults rather than");
    lines.push("  this install's own manifest. Check before installing:");
    lines.push(`    ${result.versions.fellBack.join(", ")}`);
  }
  lines.push("");
  if (ui) { ui.note(lines.join("\n").trim(), "Next steps"); ui.outro(process.exitCode ? "Project created. Retry dependency installation before starting." : "Your agent application is ready to explore. Open the README to begin."); }
  else process.stdout.write(lines.join("\n"));
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (
    parsed.command === "__dev-worker" ||
    parsed.command === "__start-worker"
  ) {
    await runWorker(parsed);
    return;
  }
  if (parsed.flags.help || ["help", "--help", "-h"].includes(parsed.command ?? "")) {
    process.stdout.write(HELP);
    return;
  }
  const createByGloveSyntax = parsed.gloveSyntax &&
    !["dev", "start", "check", "add", "remove"].includes(parsed.command ?? "");
  if (parsed.command === "init" || createByGloveSyntax || (!parsed.command && (process.stdin.isTTY || parsed.flags.yes))) {
    const directory =
      parsed.command === "init"
        ? parsed.positional[0]
        : parsed.command ?? parsed.positional[0];
    await create(directory, parsed);
    return;
  }
  if (parsed.command === "dev") {
    await superviseDev(parsed);
    return;
  }
  if (parsed.command === "start") {
    await superviseStart(parsed);
    return;
  }
  if (parsed.command === "check") {
    await check(parsed);
    return;
  }
  if (parsed.command === "add") {
    await add(parsed);
    return;
  }
  if (parsed.command === "remove") {
    await remove(parsed);
    return;
  }
  process.stdout.write(HELP);
}

main().catch((error: unknown) => {
  if (error instanceof InitCancelled) { process.exitCode = 130; return; }
  if (error instanceof UsageError) {
    process.stderr.write(`\n  ${error.message}\n\n  Run "glove foundry help" for usage.\n\n`);
  } else if (error instanceof FactoryError) {
    process.stderr.write(`\n${error.message}\n\n`);
  } else if (error instanceof Error && ["add", "remove"].some((command) => process.argv.slice(2, 4).includes(command))) {
    // What the server says, or that there is none. Where in this program it was asked doesn't help anybody.
    process.stderr.write(`\n  ${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}\n\n`);
  } else {
    process.stderr.write(
      `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
  }
  process.exitCode = 1;
});
