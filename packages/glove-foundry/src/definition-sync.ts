// What a definition says an instance does by itself: the schedules it keeps
// and the playbooks that wake it. A run tells the controller what they are.

import type { FoundryCoreCommand } from "./core-tools.js";
import { FOUNDRY_CORE_COMMAND_EVENT } from "./core-tools.js";
import type { AgentAssemblyContext, FoundryAgentDefinition, Resolvable } from "./definition.js";
import { resolveResolvable } from "./definition.js";
import { agentPlaybookId, composedPlaybookRevision, FOUNDRY_COMPOSED_PLAYBOOK_BRAND, materializeComposedPlaybook, type AgentPlaybook, type ComposedAgentPlaybook } from "./playbook.js";
import { agentScheduleActivationId, agentScheduleRevision, isFoundrySchedule, normalizeScheduleTiming, type FoundryScheduleDefinition } from "./schedule.js";

export type DesiredSchedules = Extract<FoundryCoreCommand, { readonly type: "schedule.sync" }>["schedules"];
export type SyncContext = Pick<AgentAssemblyContext, "definitionId" | "agentId" | "conversationId" | "workspaceId" | "controls">;

export function playbooksOf(definitionId: string, agentId: string, playbooks: ReadonlyArray<ComposedAgentPlaybook>): ReadonlyArray<AgentPlaybook> {
  const names = new Set<string>();
  return playbooks.map((playbook) => {
    if (playbook[FOUNDRY_COMPOSED_PLAYBOOK_BRAND] !== true) throw new Error("Agent playbooks must be created at runtime with composePlaybook(...).");
    if (names.has(playbook.name)) throw new Error(`Duplicate composed playbook name "${playbook.name}".`);
    names.add(playbook.name);
    return materializeComposedPlaybook(playbook, agentPlaybookId(definitionId, agentId, playbook.name), composedPlaybookRevision(playbook));
  });
}

export function schedulesOf(definitionId: string, agentId: string, schedules: ReadonlyArray<FoundryScheduleDefinition>): DesiredSchedules {
  const names = new Set<string>();
  return schedules.map((schedule) => {
    if (!isFoundrySchedule(schedule)) throw new Error("Agent schedules must be created with defineSchedule(...).");
    if (names.has(schedule.name)) throw new Error(`Duplicate agent schedule name "${schedule.name}".`);
    names.add(schedule.name);
    return {
      id: agentScheduleActivationId(definitionId, agentId, schedule.name),
      name: schedule.name,
      revision: agentScheduleRevision(schedule),
      message: schedule.message,
      ...(schedule.payload !== undefined ? { payload: schedule.payload } : {}),
      timing: normalizeScheduleTiming(schedule.timing),
      enabled: schedule.enabled !== false,
    };
  });
}

function send({ controls }: SyncContext, command: FoundryCoreCommand): void {
  controls.commands.push(command);
  controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: command });
}

const whose = ({ definitionId, agentId, conversationId, workspaceId }: SyncContext) => ({ definitionId, agentId, conversationId, workspaceId });

export function syncPlaybooks(context: SyncContext, id: string, playbooks: ReadonlyArray<AgentPlaybook>): void {
  send(context, { id, type: "playbook.sync", ...whose(context), playbooks });
  context.controls.emit({
    type: "foundry.definition.playbooks.composed",
    data: { count: playbooks.length, names: playbooks.map((item) => item.playbookName) },
  });
}

export function syncSchedules(context: SyncContext, id: string, schedules: DesiredSchedules): void {
  send(context, { id, type: "schedule.sync", ...whose(context), schedules });
  context.controls.emit({
    type: "foundry.definition.schedules.loaded",
    data: { count: schedules.length, names: schedules.map((item) => item.name) },
  });
}

/** Sync both again within a run, after the run changed the data that they come from. */
export async function syncDefinition(definition: FoundryAgentDefinition, context: AgentAssemblyContext<any>, because: string): Promise<void> {
  const resolve = async <T>(field: unknown): Promise<ReadonlyArray<T>> =>
    (typeof field === "function" ? await resolveResolvable(field(definition, context) as Resolvable<ReadonlyArray<T>>) : field as ReadonlyArray<T> | undefined) ?? [];
  const { definitionId, agentId, runId } = context;
  if (definition.playbooks !== undefined) syncPlaybooks(context, `playbook_sync_${runId}_${because}`, playbooksOf(definitionId, agentId, await resolve(definition.playbooks)));
  syncSchedules(context, `schedule_sync_${runId}_${because}`, schedulesOf(definitionId, agentId, await resolve(definition.schedules)));
}
