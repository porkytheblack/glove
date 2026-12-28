// What the owner allowed doesn't cover work that somebody else started.
//
// An answer from outside reaches the agent as information. Whatever the agent
// does in that turn, it does without the permissions its owner gave it
// earlier: the owner is asked again. Buttons follow a rule of their own, in
// `buttons.ts`.

import type { IGloveRunnable, SubscriberAdapter, ToolCallGuard } from "glove-core";

const OUTSIDE = "glove-terminal:outside:";
const OWN = "glove-terminal:";

/** The id of an event that tells the agent of a terminal. It says whether somebody outside had a part in it. */
export const eventId = (id: string, outside: boolean): string => `${outside ? OUTSIDE : OWN}${id}`;

export class Outsiders {
  private readonly turns = new Set<string>();
  private involved = false;

  constructor(
    private readonly glove: IGloveRunnable,
    /** Whether the call with this uid is one that a button makes. */
    private readonly fromButton: (uid: string) => boolean,
  ) {}

  /** Something that came from outside has a part in the turn that is running. */
  get inThisTurn(): boolean {
    return this.involved;
  }

  readonly subscriber: SubscriberAdapter = {
    record: async (type, data) => {
      if (type === "turn_start") this.turns.add((data as { turn_id: string }).turn_id);
      if (type === "event_injected") this.involved ||= (data as { ids: string[] }).ids.some((id) => id.startsWith(OUTSIDE));
      if (type === "turn_end") {
        this.turns.delete((data as { turn_id: string }).turn_id);
        // The turns of subagents run inside the agent's own.
        if (!this.turns.size) this.involved = false;
      }
    },
  };

  readonly guard: ToolCallGuard = async ({ tool, input, call }) => {
    if (!this.involved || this.fromButton(call.uid)) return undefined;
    const { requiresPermission } = tool;
    if (!(typeof requiresPermission === "function" ? await requiresPermission(input, call) : requiresPermission)) return undefined;
    // Without a standing permission they are asked anyway, and one that counts for a single call was given for this one.
    if (tool.rememberPermission === false || await this.glove.store.getPermission?.(tool.name, input) !== "granted") return undefined;
    const allowed = await this.glove.displayManager.pushAndWait({
      renderer: "permission_request",
      input: { renderer: "permission_request", toolName: tool.name, toolInput: input, ...(call.id ? { toolCallId: call.id } : {}), toolCallUid: call.uid },
    });
    return allowed ? undefined : `Permission denied for tool "${tool.name}". The person you work for was asked, because an answer from someone else is part of this turn.`;
  };
}
