// How an application declares a tool that takes secrets. The declaration is
// given twice: to `startExecutor`, which loads its handler, and to
// `mountVault`, which shows the tool to the agent. The handler never runs in
// the agent's process.

import type { z } from "zod";
import { HTTP_TOOL, LIST_TOOL, SAVE_TOOL, SIGN_TOOL } from "./builtin.js";
import { VaultError } from "./errors.js";
import { checkMarks, type Marks } from "./marks.js";
import type { VaultItemKind } from "./protocol.js";

/** Where in a tool's arguments a reference may stand, and what is then checked. */
export interface Accepts {
  readonly kinds: ReadonlyArray<VaultItemKind>;
  /**
   * Where the value goes: `"tool"` for the tool itself, or the path of the
   * argument that holds the URL it is sent to. For a `key` it is the path of
   * the argument that holds the data to sign.
   */
  readonly destination: string;
}

interface HandledTool {
  readonly name: string;
  /** Path of an argument → what it accepts. `*` stands for any one name, and a path covers everything below it. */
  readonly accepts: Readonly<Record<string, Accepts>>;
  /** The module whose default export runs the call: `new URL("./send-sms.js", import.meta.url)`, or its full path. */
  readonly handler: string | URL;
}

export interface VaultTool {
  readonly name: string;
  readonly marks: Marks;
  readonly handler: string;
  /** Absent for a tool the agent has already. */
  readonly own?: { readonly description: string; readonly inputSchema: z.ZodType; readonly access?: "read" | "write" };
  readonly server?: string;
}

/** A tool of the application's own whose calls run in the executor, with the real values in their arguments. */
export function vaultTool(tool: HandledTool & {
  readonly description: string;
  /** What the arguments look like. An argument that takes a reference should be a plain text here: the schema sees a stand-in, never the value. */
  readonly inputSchema: z.ZodType;
  /** Whether a call reads or changes something, for an agent whose callers may not do everything. Say it when there are such callers: without it nobody is stopped. */
  readonly access?: "read" | "write";
}): VaultTool {
  const { description, inputSchema, access } = tool;
  return { ...handled(tool), own: { description, inputSchema, ...(access ? { access } : {}) } };
}

/**
 * Let a tool the application does not control take references, such as one of
 * somebody else's MCP server. Calls with a reference go to `handler`, which
 * makes the same call from the executor with the real value in place. Every
 * other call runs as before. `server` is who receives the value: it is part
 * of the destination, and the person's prompt names it.
 */
export function markTool(tool: HandledTool & { readonly server: string }): VaultTool {
  if (!tool.server.trim() || tool.server.length > 300) throw new VaultError("not_set_up", `Say which server "${tool.name}" sends to.`);
  return { ...handled(tool), server: tool.server };
}

function handled({ name, accepts, handler }: HandledTool): VaultTool {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw new VaultError("not_set_up", "A tool's name has letters, digits, dashes and underscores.");
  if ([LIST_TOOL, SAVE_TOOL, HTTP_TOOL, SIGN_TOOL].includes(name.toLowerCase())) throw new VaultError("not_set_up", `"${name}" is a tool that comes with the vault.`);
  const marks: Marks = Object.fromEntries(Object.entries(accepts).map(([path, { kinds, destination }]) => [path, { version: "0.1", kinds: [...kinds], destination }]));
  if (!Object.keys(marks).length) throw new VaultError("not_set_up", `"${name}" accepts no references. Fold it like any other tool.`);
  checkMarks(marks);
  return { name, marks, handler: String(handler) };
}
