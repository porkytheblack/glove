// The calls that buttons make, with the tools of a Glove agent.

import { isTurnSuspended, type IGloveRunnable, type ToolCallGuard, type ToolResultData } from "glove-core";
import type { TerminalActions } from "./host";

export interface ButtonCalls extends Required<Pick<TerminalActions, "has" | "run">> {
  /** Whether a button is making the call with this uid now. */
  makes(uid: string): boolean;
  /** Take the guard off the agent again. */
  remove(): void;
}

/**
 * Make the calls of buttons as this agent would, through every check it has.
 *
 * The person the agent works for read what a button does and pressed it, so
 * their tap counts as their permission. An answer in words is what the agent
 * made of it, so there they are asked. And a button that somebody else pressed
 * never runs a tool that needs a permission.
 */
export function buttonCalls(glove: IGloveRunnable): ButtonCalls {
  const { runToolCall, addToolCallGuard } = glove;
  if (!runToolCall || !addToolCallGuard) throw tooOld("addToolCallGuard and runToolCall");
  /** The calls being made, and whether somebody outside pressed. */
  const making = new Map<string, boolean>();

  const guard: ToolCallGuard = async ({ tool, input, call }) => {
    if (!making.get(call.uid)) return undefined;
    const { requiresPermission } = tool;
    return (typeof requiresPermission === "function" ? await requiresPermission(input, call) : requiresPermission)
      ? `${tool.name} needs the permission of the person the agent works for, and somebody else pressed the button.`
      : undefined;
  };

  return {
    has: (name) => glove.tools.some((tool) => tool.name.toLowerCase() === name.toLowerCase()),
    makes: (uid) => making.has(uid),
    remove: addToolCallGuard.call(glove, guard),
    async run({ tool, input }, { terminal, answer: { by, via, tab }, signal }) {
      const uid = `terminal:${terminal.id}:${tab}`;
      making.set(uid, by.outside);
      try {
        const result = await runToolCall.call(glove, { name: tool, input: input ?? {}, uid }, {
          approved: via === "tap" && !by.outside,
          retries: 0,
          ...(signal ? { signal } : {}),
          authority: { kind: "person", ...(by.id ? { id: by.id } : {}), ...(by.outside ? { outside: true } : {}) },
        });
        return { ok: result.status === "success", ...noteOf(result) };
      } catch (error) {
        if (!isTurnSuspended(error)) throw error;
        return { ok: false, note: "It needs a permission that hasn't been given yet, so it was not run." };
      } finally {
        making.delete(uid);
      }
    },
  };
}

export const tooOld = (missing: string) => new Error(`Terminals need a newer glove-core: this agent has no ${missing}.`);

function noteOf({ status, data, message }: ToolResultData): { note?: string } {
  const note = status === "success" ? data ?? message : message ?? data;
  return note === undefined || note === null || note === "" ? {} : { note: typeof note === "string" ? note : JSON.stringify(note) };
}
