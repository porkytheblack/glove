import { fileURLToPath } from "node:url";
import { canRead, recordOwnershipOf, type ToolCallContext, type ToolResultData } from "glove-core";
import { defineApp } from "glove-foundry";
import { dataDir } from "../../../lib/paths.js";
import type { Ticket } from "../../../lib/tickets.js";

/** The owner's own instance has no parents; a child always has one. */
const isOwner = (call: ToolCallContext) => !call.actor?.parents?.length;

/** Staff see a ticket whole; anyone else never sees the internal notes. */
const forCustomer = ({ internalNotes: _notes, ...ticket }: Ticket) => ticket;

/**
 * Who may read which ticket, decided by Foundry's record owners: a ticket
 * the owner handed to this instance reads as "mine", the rest as "others".
 */
async function visible(tickets: ReadonlyArray<Ticket>, call: ToolCallContext) {
  if (isOwner(call)) return tickets;
  const owned = await recordOwnershipOf(call, tickets.map((ticket) => ({ app: "tickets", id: ticket.id })));
  return tickets.map((ticket, index) => canRead(call.actor?.access, owned[index]!)
    ? forCustomer(ticket)
    : { id: ticket.id, status: ticket.status });
}

/** A bridged MCP tool returns the server's text: here, JSON. */
const parse = <T>(result: ToolResultData) => JSON.parse(String(result.data)) as T;

/**
 * The helpdesk, as an app an Acme instance installs. Its tools come from the
 * MCP server; the app adds what the server cannot know: who is asking.
 */
export default defineApp({
  description: "Acme's helpdesk: search and read tickets, refund orders",
  mcp: {
    entry: () => ({
      name: "Acme tickets",
      description: "Acme's helpdesk",
      transport: {
        kind: "stdio",
        command: process.execPath,
        args: ["--import", "tsx", fileURLToPath(new URL("../../../lib/tickets-server.ts", import.meta.url)), dataDir()],
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      },
      connectTimeoutMs: 15_000,
    }),
    // Reads run; refunds wait for the owner's approval. A child never asks:
    // its grant on this app decides first.
    tools: (tool) => tool.readOnly ? "allow" : "ask",
    // Keyed by the server's own tool names. Each rule sees the caller.
    redact: {
      search_tickets: async (result, { call }) => result.status !== "success"
        ? result
        : { ...result, data: JSON.stringify(await visible(parse<Ticket[]>(result), call)) },
      get_ticket: async (result, { call }) => result.status !== "success"
        ? result
        : { ...result, data: JSON.stringify((await visible([parse<Ticket>(result)], call))[0]) },
    },
  },
});
