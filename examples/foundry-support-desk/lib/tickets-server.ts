// Acme's helpdesk as a stdio MCP server: the kind of server a vendor ships.
// It knows nothing of Foundry, instances or grants. It only says which tools
// read (readOnlyHint) and which change something; the app does the rest.
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// The data directory comes as an argument: a stdio server gets no
// environment from the agent beyond the basics.
if (process.argv[2]) process.env.SUPPORT_DATA_DIR = process.argv[2];
const { readRefunds, readTickets, writeRefunds } = await import("./tickets.js");

const server = new McpServer({ name: "acme-tickets", version: "1.0.0" });
const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

server.registerTool("search_tickets", {
  description: "Search the helpdesk. Returns every ticket that matches, internal notes included.",
  inputSchema: { query: z.string().optional() },
  annotations: { readOnlyHint: true },
}, ({ query }) => json(readTickets().filter((ticket) =>
  !query || `${ticket.subject} ${ticket.body}`.toLowerCase().includes(query.toLowerCase()))));

server.registerTool("get_ticket", {
  description: "Read one ticket by id, internal notes included.",
  inputSchema: { id: z.string() },
  annotations: { readOnlyHint: true },
}, ({ id }) => {
  const ticket = readTickets().find((candidate) => candidate.id === id);
  return ticket ? json(ticket) : { content: [{ type: "text" as const, text: `No ticket ${id}.` }], isError: true };
});

// No readOnlyHint: this one moves money.
server.registerTool("refund_order", {
  description: "Refund an amount on an order.",
  inputSchema: { order: z.string(), amount: z.number().positive() },
}, ({ order, amount }) => {
  const refund = { id: `rf_${randomUUID().slice(0, 8)}`, order, amount };
  writeRefunds([...readRefunds(), refund]);
  return json(refund);
});

await server.connect(new StdioServerTransport());
