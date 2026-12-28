// The stages an agent goes through. Which one it is in is data on the agent:
// `context.stage`. Without it, an agent is in the first.

import { Effect } from "effect";
import type { GloveFoldArgs } from "glove-core";
import { z } from "zod";
import { GoalRunner } from "glove-memory/goals";
import { resolveResolvable, type AgentAssemblyContext, type FoundryAgentDefinition } from "../definition.js";
import { syncDefinition } from "../definition-sync.js";
import { foundryGuidanceSubject } from "../guidance.js";
import type { AgentInstance } from "../primitives.js";

export interface StageStep {
  readonly name: string;
  readonly until?: string;
}

export function stageOf<T extends StageStep>(stages: ReadonlyArray<T>, { context }: Pick<AgentInstance, "context">): T | undefined {
  return stages.find(({ name }) => name === context.stage) ?? stages[0];
}

/** The tool with which an agent says that its stage is over. None in a stage that the application ends, or in the last one. */
export function nextStageTool(definition: FoundryAgentDefinition, context: AgentAssemblyContext, stages: ReadonlyArray<StageStep>): GloveFoldArgs<{ why: string }> | undefined {
  const now = stageOf(stages, context.agentInstance);
  const next = now && stages[stages.indexOf(now) + 1];
  if (!now?.until || !next) return undefined;
  return {
    name: "next_stage",
    description: `You are in the stage "${now.name}". It is over when: ${now.until} Call this then, and only then, to go on to "${next.name}". What you can do there is yours from the next message on.`,
    inputSchema: z.object({ why: z.string().trim().min(1).max(1000).describe("How you know that this stage is over.") }),
    async do({ why }) {
      const open = await openGoals(definition, context);
      if (open.length) return { status: "error", message: `This stage has goals that are still open: ${open.join(", ")}. Settle them first.`, data: null };
      const { data } = context;
      const agent = await Effect.runPromise(data.getAgent(context.agentId));
      if (!agent) throw new Error(`Agent "${context.agentId}" no longer exists.`);
      if (stageOf(stages, agent)?.name !== now.name) return { status: "error", message: "You are in another stage already.", data: null };
      const moved: AgentInstance = { ...agent, context: { ...agent.context, stage: next.name }, updatedAt: new Date().toISOString() };
      await Effect.runPromise(data.putAgent(moved));
      // Its schedules and playbooks begin now, and not with whatever message comes next.
      await syncDefinition(definition, { ...context, agentInstance: moved }, next.name);
      context.controls.emit({ type: "foundry.factory.stage", data: { from: now.name, to: next.name, why } });
      return { status: "success", data: `You are in the stage "${next.name}" from the next message on.` };
    },
  };
}

/** The titles of the goals that an agent hasn't settled. */
async function openGoals(definition: FoundryAgentDefinition, context: AgentAssemblyContext<any>): Promise<ReadonlyArray<string>> {
  const goals = typeof definition.goals === "function" ? await resolveResolvable(definition.goals(definition, context)) : definition.goals;
  if (!goals?.program) return [];
  const { adapter, program, scope } = goals;
  const status = await new GoalRunner(adapter, { scope: typeof scope === "object" ? scope : { subject: foundryGuidanceSubject(context, scope), key: program.key } }).status();
  return (status?.goals ?? []).filter(({ status }) => status === "active" || status === "pending").map(({ definition: { title } }) => title);
}
