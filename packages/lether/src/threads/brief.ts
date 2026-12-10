/**
 * What an extension may add to a child thread's brief.
 *
 * The brief is the first message a child reads and all it knows of the job
 * (unless it is a fork). An extension that knows something about the area
 * the goal names, such as a map of the code there, can add it here without
 * the core knowing what the extension is.
 */
import type { LetherExtension } from "../extension.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";

/** What the parent asked for, as the brief hook sees it. */
export interface BriefRequest {
  goal: string;
  /** The kind of thread: self, explore, verifier or a custom one. */
  agent: string;
}

export interface BriefContribution {
  /**
   * Text for a new child's brief, after the parent's goal. Return undefined
   * to add nothing. Keep it short: the whole brief must fit in one message
   * (`threads.maxBodyChars`), and what does not fit is cut.
   */
  brief?: (session: Session, parent: LetherThread, child: LetherThread, request: BriefRequest) => string | undefined | Promise<string | undefined>;
}

/** An extension, with the brief hook until `LetherExtension` declares it. */
export type LetherExtensionWithBrief = LetherExtension & BriefContribution;

/**
 * The brief a new child starts from: the goal, then what extensions added,
 * each marked with the extension's name and cut to the room left.
 */
export async function composeBrief(
  extensions: ReadonlyArray<LetherExtension>,
  session: Session,
  parent: LetherThread,
  child: LetherThread,
  request: BriefRequest,
  maxChars: number,
): Promise<string> {
  let body = request.goal;
  for (const extension of extensions) {
    const hook = (extension as LetherExtensionWithBrief).brief;
    if (!hook) continue;
    let added: string | undefined;
    try {
      added = (await hook(session, parent, child, request))?.trim();
    } catch {
      // A brief is help, not a requirement: an extension that fails adds nothing.
      continue;
    }
    if (!added) continue;
    const open = `\n\n<brief-context from="${extension.name}">\n`;
    const close = "\n</brief-context>";
    const room = maxChars - body.length - open.length - close.length;
    if (room < 200) break;
    body += `${open}${added.length > room ? `${added.slice(0, room - 2)}\n…` : added}${close}`;
  }
  return body;
}
