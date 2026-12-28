// What the author of a tool's handler needs to know. The handler is a module
// of its own whose default export is a `VaultToolHandler`. The executor loads
// it when it starts, and the agent's process never does.

export interface VaultToolContext {
  /** Aborted when the call is stopped or has taken too long. Pass it on to whatever the handler waits for. */
  readonly signal: AbortSignal;
  readonly agent: { readonly id: string; readonly name?: string };
  readonly task?: string;
  /** The tool call. A service that takes an idempotency key can be given this. */
  readonly uid: string;
}

/**
 * `args` are the call's arguments with the real values in place of the
 * references. What it returns must be plain JSON. The executor searches it
 * for the values before it leaves the process, and an error's message too.
 *
 * Send a value only to the place the tool is for. Never return one in another
 * form, such as reversed or encrypted: nothing would recognise it.
 */
export type VaultToolHandler<Args = Record<string, unknown>> = (args: Args, context: VaultToolContext) => unknown;
