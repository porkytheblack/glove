import type { ContentPart, GloveFoldArgs, Message, ModelPromptResult, ToolGroup } from "glove-core";
import { assertRuntimeContext, attachRuntimeContext, type MemoryContextDelivery, type RuntimeContextTarget } from "../runtime-context";
import type { DisplayManagerAdapter } from "glove-core";
import type { FormAdapter } from "../../forms/adapter";
import type { FormMemoryAdapters } from "../../forms/bridge";
import type { FormRegistry } from "../../forms/registry";
import { groupFoldArgs, selectFoldArgs, type ToolSelection } from "../selection";
import type { FormPreparationConfig } from "../../forms/preparation";
import { FormRunner } from "../../forms/runner";
import { buildFormAbandonTool } from "./abandon";
import { buildFormFillTool } from "./fill";
import { buildFormHistoryTool, type FormReaderOptions } from "./history";
import { buildFormInspectTool } from "./inspect";
import { buildFormListTool } from "./list";
import { buildFormReviseTool } from "./revise";
import { buildFormStartTool } from "./start";
import { buildFormStatusTool } from "./status";

export {
  buildFormAbandonTool,
  buildFormFillTool,
  buildFormHistoryTool,
  buildFormInspectTool,
  buildFormListTool,
  buildFormReviseTool,
  buildFormStartTool,
  buildFormStatusTool,
};
export type { FormReaderOptions };

/** The full write surface. Order matches §7. */
export function buildFormRunnerTools(runner: FormRunner): Array<GloveFoldArgs<any>> {
  return [
    buildFormListTool(runner),
    buildFormStartTool(runner),
    buildFormStatusTool(runner),
    buildFormInspectTool(runner),
    buildFormFillTool(runner),
    buildFormReviseTool(runner),
    buildFormAbandonTool(runner),
  ];
}

export function buildFormReaderTools(
  adapter: FormAdapter,
  options: FormReaderOptions = {},
): Array<GloveFoldArgs<any>> {
  return [buildFormHistoryTool(adapter, options)];
}

/** Tool mounting and runtime context injection. Proxies forward addContextProvider to Glove. */
export interface FormEnableTarget extends RuntimeContextTarget {
  fold: <I>(args: GloveFoldArgs<I>) => unknown;
  /** When present (glove-core >=4.4), pre-turn work runs here so event wakes get it too. */
  addTurnPreparer?: (prepare: (signal?: AbortSignal) => void | Promise<void>) => () => void;
  getSystemPrompt(): string;
  setSystemPrompt(prompt: string): void;
  processRequest(
    request: string | ContentPart[],
    signal?: AbortSignal,
  ): Promise<ModelPromptResult | Message>;
}

/**
 * Run `prepare` before every turn. A Glove with turn preparers runs it for
 * requests and event wakes alike; older runnables and proxies fall back to
 * wrapping `processRequest`, which covers requests only.
 */
export function beforeEveryTurn(glove: FormEnableTarget, prepare: () => Promise<void>): void {
  if (typeof glove.addTurnPreparer === "function") {
    glove.addTurnPreparer(prepare);
    return;
  }
  const original = glove.processRequest.bind(glove);
  glove.processRequest = async (request, signal) => { await prepare(); return original(request, signal); };
}

/** `include` / `filter` choose which of the form tools each model request is offered; neither, all of them. */
export interface UseFormRunnerConfig extends ToolGroup {
  preparation?: FormPreparationConfig;
  registry: FormRegistry;
  /** Conversation id / user id / matter id. A thunk when it varies per turn. */
  subject: string | (() => string);
  /** Wired into `ctx.memory` for executors. */
  memory?: FormMemoryAdapters;
  display?: DisplayManagerAdapter;
  actor?: string;
  source?: string;
  /** Skip tier-0 runtime context and drive it yourself. */
  injectStatus?: boolean;
  /** How tier-0 reaches the model: `"iteration"` (default), `"request"` or `"history"` (key `glove.forms`). */
  delivery?: MemoryContextDelivery;
  /**
   * Narrow the folded surface. `{ deny: ["abandon"] }` leaves the agent
   * unable to close an instance out; `{ allow: ["list", "status", "fill"] }`
   * keeps it to the straight-line path.
   */
  tools?: ToolSelection;
}

/**
 * Mount form tools and an optional transient tier-0 snapshot before every model
 * iteration. Preparation/recovery run before requests; tool commits prepare
 * subsequent steps. System instructions and persisted history are unchanged.
 */
export function useFormRunner<G extends FormEnableTarget>(
  glove: G,
  adapter: FormAdapter,
  config: UseFormRunnerConfig,
): { glove: G; runner: FormRunner } {
  const assertPreparationAgent = () => {
    if (Object.is(config.preparation?.preparer.config.agent, glove)) throw new Error("Preparation requires a dedicated Glove agent, separate from the workflow agent");
  };
  assertPreparationAgent();
  if (config.injectStatus !== false) assertRuntimeContext(glove);
  const runner = new FormRunner(adapter, {
    preparation: config.preparation,
    registry: config.registry,
    subject: config.subject,
    memory: config.memory,
    display: config.display,
    actor: config.actor,
    source: config.source,
  });

  for (const tool of groupFoldArgs(selectFoldArgs(buildFormRunnerTools(runner), config.tools), config)) {
    glove.fold(tool);
  }

  /** What an interruption had held up and failed when it was finished, for the turn that finished it. */
  let late: string[] = [];
  if (config.injectStatus !== false) attachRuntimeContext(glove, async () => {
    const status = config.preparation ? await runner.tier0() : await runner.tier0().catch(() => "");
    return [status, ...late].filter(Boolean).join("\n");
  }, { delivery: config.delivery ?? "iteration", key: "glove.forms" });
  beforeEveryTurn(glove, async () => {
    assertPreparationAgent();
    late = [];
    const failed = await runner.recover().catch((error: unknown) => {
      if (config.preparation) throw error;
      // The forms can't be read now. What is owed stays written down for the next turn.
      return [];
    });
    late = failed.map(({ form, hookId, message }) => `[form: ${form}] interrupted earlier and finished now, and it failed: ${hookId} — ${message}`);
    const instance = config.preparation ? await runner.activeInstance() : null;
    if (instance) await runner.prepare({ instanceId: instance.id });
  });

  return { glove, runner };
}

/** Read past fills. No writes, no executors. */
export function useFormReader<G extends { fold: <I>(args: GloveFoldArgs<I>) => unknown }>(
  glove: G,
  adapter: FormAdapter,
  options: FormReaderOptions & ToolGroup & { tools?: ToolSelection } = {},
): G {
  for (const tool of groupFoldArgs(selectFoldArgs(buildFormReaderTools(adapter, options), options.tools), options)) {
    glove.fold(tool);
  }
  return glove;
}
