// What a terminal needs of a cache: the queries it shows, and the tables and
// fields its buttons write to.

import type { CacheNames } from "./check";
import type { TerminalDocument, TerminalOperation, TerminalProblem } from "./document";
import type { TerminalCaches } from "./host";
import { titleOf } from "./note";
import type { StoredTerminal } from "./terminal";

/** The design of a cache, as far as terminals look at it. A definition of `glove-caches` is one. */
export interface CacheDesign extends CacheNames {
  readonly cache: string;
}

interface ButtonWrite {
  readonly at: string;
  readonly button: string;
  readonly operation: Extract<TerminalOperation, { op: "write" }>;
}

function writesOf(document: TerminalDocument): ButtonWrite[] {
  const writes: ButtonWrite[] = [];
  for (const [name, panels] of [["tabs", document.tabs], ["layers", document.layers]] as const) {
    panels?.forEach((panel, index) => {
      for (const [place, buttons] of [["buttons", panel.buttons], ["list.buttons", panel.list?.buttons]] as const) {
        buttons?.forEach((button, position) => button.on_tap?.forEach((operation, step) => {
          if (operation.op === "write") writes.push({ at: `${name}[${index}].${place}[${position}].on_tap[${step}]`, button: button.id, operation });
        }));
      }
    });
  }
  return writes;
}

/** What could never work about the writes behind a document's buttons, before anybody presses one. */
export async function writeProblems(document: TerminalDocument, caches: TerminalCaches): Promise<TerminalProblem[]> {
  const found = await Promise.all(writesOf(document).map(async ({ at, operation }) =>
    (await caches.check?.({ cache: operation.cache, write: operation.write }) ?? []).map(({ at: where, problem }) => ({ at: `${at}.${where}`, problem }))));
  return found.flat();
}

/** What an open terminal would lose if a cache had this design, for the agent that wants to change it. */
export async function lostWith(design: CacheDesign, terminal: StoredTerminal, caches: TerminalCaches): Promise<string[]> {
  const which = `The terminal "${titleOf(terminal)}" (${terminal.id}) is open`;
  const lost: string[] = [];
  for (const { cache, query, args = {} } of Object.values(terminal.document.rows ?? {})) {
    if (cache !== design.cache) continue;
    const next = design.queries && Object.hasOwn(design.queries, query) ? design.queries[query]! : undefined;
    if (!next) {
      lost.push(`${which} and shows the query "${query}", which the new design doesn't have.`);
      continue;
    }
    const takes = Object.keys(next.args ?? {});
    const without = Object.keys(args).filter((name) => !takes.includes(name));
    const missing = takes.filter((name) => !Object.hasOwn(args, name));
    if (without.length || missing.length) {
      lost.push(`${which}, and the query "${query}" that it shows takes other arguments in the new design: ${takes.join(", ") || "none"}. The terminal gives it ${Object.keys(args).join(", ") || "none"}.`);
    }
  }
  for (const { button, operation } of writesOf(terminal.document)) {
    if (operation.cache !== design.cache) continue;
    const [first] = await caches.check?.({ cache: design.cache, write: operation.write, definition: design }) ?? [];
    if (first) lost.push(`${which}, and its button "${button}" couldn't write any more. ${first.problem}`);
  }
  return lost;
}
