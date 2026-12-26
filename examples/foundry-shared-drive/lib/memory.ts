import { Effect } from "effect";
import { defineMemory } from "glove-foundry";

/**
 * A memory profile that puts what the team knows in front of the model, as
 * `<memory profile="…">` context on every request. Foundry mounts a profile
 * only for an instance allowed it: the owner gets all three, a child only
 * what it was granted, and anything under a child only what every ancestor
 * was granted too.
 */
function profile(id: string, description: string, text: string) {
  return defineMemory({
    id,
    description,
    mount: ({ glove }) => Effect.sync(() => {
      glove.addContextProvider(() => `<memory profile="${id}">\n${text}\n</memory>`, { delivery: "request" });
    }),
  });
}

export const styleGuide = profile("style-guide", "How the team writes", "Sentence case for headings. No exclamation marks.");
export const clientList = profile("client-list", "Who the team works for", "Clients: Harbour Coffee, Linden Books.");
export const payroll = profile("payroll", "Who is paid what", "Ana: 92k. Tom: 78k.");
