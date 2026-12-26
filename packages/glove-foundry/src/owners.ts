/**
 * Who an agent works for, and who people are told is asking. There is one
 * answer for all of it: the links of terminals, the secrets of a vault, and
 * messages that cross from one person's agents to another's.
 */
import type { FoundryApplicationOptions } from "./application.js";
import type { AgentInstance } from "./primitives.js";

/** The person an agent works for, in the application's own ids. */
export function ownerOf(application: Pick<FoundryApplicationOptions, "owner">, agent: AgentInstance): string {
  return application.owner?.(agent) ?? agent.workspaceId;
}

/** Who people are told is asking. */
export function shownAs(application: Pick<FoundryApplicationOptions, "shownAs">, agent: AgentInstance): { readonly name?: string; readonly works_for?: string } {
  return application.shownAs?.(agent) ?? (agent.name ? { name: agent.name } : {});
}
