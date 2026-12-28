/**
 * Who an agent works for, who wrote to it, and who people are told is asking.
 * There is one answer for all of it: the links of terminals, the secrets of a
 * vault, and messages that cross from one person's agents to another's.
 */
import type { FoundryApplicationOptions } from "./application.js";
import type { IngressContext } from "./integration.js";
import type { AgentInstance } from "./primitives.js";

/** Something that came in by a route, for an agent that is to hear of it. */
export interface FoundryArrival extends IngressContext {
  readonly agent: AgentInstance;
  readonly eventId: string;
  /** Which event of the transmission it is. */
  readonly eventName: string;
  readonly threadKey: string;
  /** What the event says, as the transmission hands it to the agent. */
  readonly event: unknown;
}

/** The person an agent works for, in the application's own ids. */
export function ownerOf(application: Pick<FoundryApplicationOptions, "owner">, agent: AgentInstance): string {
  return application.owner?.(agent) ?? agent.workspaceId;
}

/** Who people are told is asking. */
export function shownAs(application: Pick<FoundryApplicationOptions, "shownAs">, agent: AgentInstance): { readonly name?: string; readonly works_for?: string } {
  return application.shownAs?.(agent) ?? (agent.name ? { name: agent.name } : {});
}
