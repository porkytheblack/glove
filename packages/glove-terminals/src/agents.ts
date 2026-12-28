// For an application with many agents behind one address, each with terminals
// of its own: whose terminal a link leads to, and which agents still have
// something to be told after a restart.

import type { TerminalStore } from "./store";
import { idOf, sameToken } from "./tokens";

/** The agent whose terminal this link leads to. `token` is the last part of the link. Undefined when it leads nowhere. */
export async function agentOf(store: Pick<TerminalStore, "get">, token: string): Promise<string | undefined> {
  const terminal = await store.get(await idOf(token));
  return terminal && sameToken(terminal.token, token) ? terminal.agent : undefined;
}

/**
 * The agents an earlier process left something undone for, such as an answer
 * they weren't told of. Ask when the application starts and build each of
 * them: `mountTerminals` goes on from there.
 */
export async function agentsWithWork(store: Pick<TerminalStore, "list">): Promise<string[]> {
  return [...new Set((await store.list({ work: true })).map((terminal) => terminal.agent))];
}
