import type { AccessInput } from "glove-foundry";

/**
 * What the team grants a contractor: read every document, change only what
 * it wrote, and never delete. `get_document` and the rest are keyed by tool
 * name here; a key can also be the id of an app or MCP connection, which
 * covers every tool that came from it.
 */
export const CONTRACTOR_ACCESS: Readonly<Record<string, AccessInput>> = {
  list_documents: { read: "all", write: "mine" },
  get_document: { read: "all", write: "mine" },
  create_document: { read: "all", write: "mine" },
  edit_document: { read: "all", write: "mine" },
  delete_document: { read: "all", write: "none" },
};

/** The contractor's memory: how the team writes and who it writes for. Not payroll. */
export const CONTRACTOR_MEMORY = ["style-guide", "client-list"];

export const CONTRACTOR_INSTRUCTIONS = "You are helping with the brand refresh. Work in documents you write; ask the team for anything else.";

/**
 * What the contractor asks for its intern: more than it has itself. Foundry
 * stores it as asked, and holds the intern to the contractor's grants at
 * every run, so asking does not make it so.
 */
export const INTERN_ASKS: Readonly<Record<string, AccessInput>> = {
  list_documents: "all",
  create_document: "all",
  edit_document: "all",
  delete_document: "all",
};

/** Payroll is asked for too; the contractor never had it, so neither does the intern. */
export const INTERN_MEMORY = ["style-guide", "payroll"];
