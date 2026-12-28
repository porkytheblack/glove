// What an agent hears of something it was told to wait for, once that is over.

import type { VaultCallReply } from "./protocol.js";

/** What became of a call, or of a request to save something. Each entry of `vault.untold()` is one. */
export type Outcome =
  | { readonly about: "call"; readonly id: string; readonly tool: string; readonly reply: VaultCallReply }
  | { readonly about: "save"; readonly id: string; readonly title: string; readonly saved: boolean };

/** An outcome in words for the agent. `result: false` leaves out what a call returned, for a host that keeps the text somewhere. */
export function outcomeText(outcome: Outcome, { result = true }: { readonly result?: boolean } = {}): string {
  if (outcome.about === "save") {
    const { id, title, saved } = outcome;
    return saved ? `The person saved "${title}". You can use it now: ${JSON.stringify({ $vault: id })}` : `The person did not save "${title}" (${id}).`;
  }
  const { id, tool, reply } = outcome;
  const call = `The call of ${tool} you were waiting for (${id})`;
  if (!reply.ok) return `${call} ended: ${reply.message} (${reply.code})`;
  return `${call} went through.${result ? ` What it returned:\n${JSON.stringify(reply.result)}` : ""}`;
}
