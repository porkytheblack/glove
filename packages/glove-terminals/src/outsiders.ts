// What the owner allowed doesn't cover work that somebody else started.
//
// An answer from outside reaches the agent as information. Whatever the agent
// does in that turn, it does without the permissions its owner gave it
// earlier: the owner is asked again. And a button somebody else pressed never
// runs a tool that needs the owner's permission.

import type { IGloveRunnable, SubscriberAdapter, ToolCallGuard } from "glove-core";

const OUTSIDE = "glove-terminal:outside:";
const OWN = "glove-terminal:";

/** The id of an event that tells the agent of a terminal. It says whether somebody outside had a part in it. */
export const eventId = (id: string, outside: boolean): string => `${outside ? OUTSIDE : OWN}${id}`;

export class Outsiders {
  private readonly turns = new Set<string>();
  /** The calls that buttons are making, and whether somebody outside pressed them. */
  private readonly pressed = new Map<string, boolean>();
  private involved = false;

  constructor(private readonly glove: IGloveRunnable) {}

  /** Something that came from outside has a part in the turn that is running. */
  get inThisTurn(): boolean {
    return this.involved;
  }

  /** Make the call of a button. */
  async pressing<T>(uid: string, outside: boolean, call: () => Promise<T>): Promise<T> {
    this.pressed.set(uid, outside);
    try {
      return await call();
    } finally {
      this.pressed.delete(uid);
    }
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
    const outside = this.pressed.get(call.uid);
    if (outside === false || (outside === undefined && !this.involved)) return undefined;
    const { requiresPermission } = tool;
    if (!(typeof requiresPermission === "function" ? await requiresPermission(input, call) : requiresPermission)) return undefined;
    if (outside) return `${tool.name} needs the permission of the person the agent works for, and somebody else pressed the button.`;
    // Without a standing permission they are asked anyway.
    if (await this.glove.store.getPermission?.(tool.name, input) !== "granted") return undefined;
    const allowed = await this.glove.displayManager.pushAndWait({
      renderer: "permission_request",
      input: { renderer: "permission_request", toolName: tool.name, toolInput: input, ...(call.id ? { toolCallId: call.id } : {}), toolCallUid: call.uid },
    });
    return allowed ? undefined : `Permission denied for tool "${tool.name}". The person you work for was asked, because an answer from someone else is part of this turn.`;
  };
}
