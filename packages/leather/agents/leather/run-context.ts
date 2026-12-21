import { loadConfig, type LeatherConfig } from "../../src/config.js";
import { Workspace } from "../../src/workspace.js";
import type { Mode } from "./prompt.js";

/** What a Leather instance holds: the project it works on. Everything else is read from the project. */
export interface ProjectContext {
  readonly root: string;
}

export interface RunContext {
  readonly ws: Workspace;
  readonly config: LeatherConfig;
  readonly mode: Mode;
}

interface Assembly {
  readonly runId: string;
  readonly agentInstance: { readonly context: Readonly<Record<string, unknown>> };
  readonly request: { readonly context?: Readonly<Record<string, unknown>> };
}

const runs = new Map<string, Promise<RunContext>>();

/**
 * The project, its config and the mode, resolved once per run and shared by
 * every resolver in it. The config is read fresh each run, so an edit to
 * leather.json applies to the next message.
 */
export function runContext(ctx: Assembly): Promise<RunContext> {
  let found = runs.get(ctx.runId);
  if (!found) {
    found = (async () => {
      const root = (ctx.agentInstance.context as Partial<ProjectContext>).root;
      if (typeof root !== "string" || !root) throw new Error("This Leather instance has no project root in its context.");
      const ws = await Workspace.open(root);
      const config = await loadConfig(ws.root);
      const mode: Mode = ctx.request.context?.mode === "plan" ? "plan" : "build";
      return { ws, config, mode };
    })();
    runs.set(ctx.runId, found);
  }
  return found;
}
