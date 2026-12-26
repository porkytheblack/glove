/**
 * Serving the links of terminals, in your application.
 *
 * Foundry listens on its own machine and doesn't know who a person is. Your
 * application does, so it serves the links and passes on what people do.
 */
import { createTerminalHandler as createHandler, type TerminalAccessDecision, type TerminalHandlerOptions } from "glove-terminals/http";
import type { FoundryTerminal, FoundryTerminals } from "./terminals.js";

export type { TerminalAccessDecision } from "glove-terminals/http";
export type { FoundryTerminal, FoundryTerminalFilter, FoundryTerminals } from "./terminals.js";

export interface FoundryTerminalHandlerOptions extends Omit<TerminalHandlerOptions, "terminals" | "access" | "previewImage"> {
  /** What `createFoundryClient` returned, or the runtime itself when your application runs in its process. */
  readonly foundry: { readonly terminals: FoundryTerminals };
  /**
   * Who is asking, and what they get. Asked for every request. Hold the person
   * your application has signed in against `terminal.ownerId`, and say
   * `outside: true` of anybody the agent doesn't work for: what they answer is
   * information then, and never permission.
   */
  readonly access: (asked: { readonly request: Request; readonly terminal: FoundryTerminal }) => TerminalAccessDecision | Promise<TerminalAccessDecision>;
  /** The `https` address of a picture for the preview chat apps show. Anybody with the link may see it. */
  readonly previewImage?: (terminal: FoundryTerminal) => string | undefined | Promise<string | undefined>;
}

/** One function from a web request to a web response, for the page a terminal's address leads to and everything below it. */
export function createTerminalHandler({ foundry, access, previewImage, ...options }: FoundryTerminalHandlerOptions): (request: Request) => Promise<Response> {
  return createHandler({
    ...options,
    terminals: () => foundry.terminals,
    // Everything `foundry.terminals` finds is a terminal of Foundry, with whose it is.
    access: ({ request, terminal }) => access({ request, terminal: terminal as FoundryTerminal }),
    ...(previewImage ? { previewImage: (terminal) => previewImage(terminal as FoundryTerminal) } : {}),
  });
}
