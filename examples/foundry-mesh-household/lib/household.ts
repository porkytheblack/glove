import type { AgentInstance, FoundryMeshLinkPolicy } from "glove-foundry";

/**
 * Who is who, as instance data: `person` is whose agent it is, `household`
 * is the home it belongs to. Changing a link is changing this data; no code
 * and no prompt is involved.
 */
export interface HouseholdContext {
  readonly person: string;
  readonly household?: string;
}

const who = (agent: AgentInstance) => agent.context as Partial<HouseholdContext>;

/**
 * The policy on the link from `self` to `peer`: what a message from `peer`
 * may make `self` do. Decided on the receiving side, per thread, from data.
 *
 * - The same person's other agent (Jo's phone, for Jo): no limit.
 * - Someone in the same household: read the list, change nothing. The write
 *   tools stay offered with `write: "none"`, so a change is refused, not hidden.
 * - Anyone else: talk only. No entry means no tool, so none is offered.
 */
export function householdLink(self: AgentInstance, peer: AgentInstance): FoundryMeshLinkPolicy | undefined {
  const mine = who(self);
  const theirs = who(peer);
  if (theirs.person && theirs.person === mine.person) return undefined;
  if (theirs.household && theirs.household === mine.household) {
    return {
      access: {
        list_items: { read: "all" },
        add_item: { read: "all", write: "none" },
        remove_item: { read: "all", write: "none" },
      },
    };
  }
  return { access: {} };
}
