import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { FoundryRuntime, FoundryServer, type AgentInstance } from "glove-foundry";
import { packageDir, projectKey, projectStateDir } from "./paths.js";
import { runShell } from "./shell.js";

/** The definition every project is an instance of: `agents/leather/agent.ts`. */
export const LEATHER_ROUTE = "leather";

export interface Engine {
  readonly root: string;
  readonly stateDir: string;
  readonly runtime: FoundryRuntime;
  readonly project: AgentInstance;
  readonly server?: FoundryServer;
  readonly url?: string;
  stop(): Promise<void>;
}

/** The project a directory belongs to: its git work tree, or the directory itself. */
export async function findProjectRoot(dir: string): Promise<string> {
  const result = await runShell("git rev-parse --show-toplevel", { cwd: dir, timeoutMs: 5_000 });
  return realpath(result.exitCode === 0 ? result.output.trim() : dir);
}

async function alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * One Leather process per project at a time: Foundry needs one runtime per
 * data store, or schedules and runs would be armed twice.
 */
async function lock(file: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, String(process.pid), { flag: "wx" });
      return () => rm(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number((await readFile(file, "utf8").catch(() => "")).trim());
      if (pid && (await alive(pid))) {
        throw new Error(`Leather is already running in this project (pid ${pid}). Use that session, or stop it first.`);
      }
      await rm(file, { force: true });
    }
  }
  throw new Error(`Could not take the lock at ${file}.`);
}

export interface EngineOptions {
  /** Also serve Foundry's HTTP API and inspector. */
  readonly serve?: { readonly host: string; readonly port: number };
}

/**
 * Starts Foundry in this process for one project: discovers Leather's agent,
 * opens the project's data, and makes sure the project has its instance.
 */
export async function startEngine(dir: string, options: EngineOptions = {}): Promise<Engine> {
  const root = await findProjectRoot(dir);
  const stateDir = projectStateDir(root);
  await mkdir(stateDir, { recursive: true });
  // Read by foundry.application.ts and every run process Foundry starts.
  process.env.LEATHER_STATE_DIR = stateDir;
  const unlock = await lock(join(stateDir, "leather.lock"));

  try {
    const applicationFilePath = join(packageDir, "foundry.application.ts");
    const { default: application } = await import(applicationFilePath);
    const { default: config } = await import(join(packageDir, "foundry.config.ts"));
    const runtime = await FoundryRuntime.discover({
      rootDir: packageDir,
      agentsDir: join(packageDir, "agents"),
      application,
      applicationFilePath,
      config,
    });
    await runtime.start();

    const id = `project-${projectKey(root)}`;
    const project = (await runtime.listAgentInstances(LEATHER_ROUTE)).find((agent) => agent.id === id)
      ?? (await runtime.createAgent(LEATHER_ROUTE, { id, workspaceId: "local", name: basename(root), context: { root } }));

    let server: FoundryServer | undefined;
    let url: string | undefined;
    if (options.serve) {
      server = new FoundryServer(runtime, options.serve);
      url = (await server.listen()).url;
    }

    return {
      root,
      stateDir,
      runtime,
      project,
      server,
      url,
      async stop() {
        try {
          await server?.close();
          await runtime.stop();
        } finally {
          await unlock();
        }
      },
    };
  } catch (error) {
    await unlock();
    throw error;
  }
}
