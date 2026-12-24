// A small MCP server over stdio (newline-delimited JSON-RPC), with no
// dependencies, for tests. Arguments:
//   --marker <file>   append "start" when it starts and "stop" when stdin closes
//   --fail            write an error to stderr and exit 1 before answering
//   --name <name>     the server name it reports
//   --list-changed    advertise tools.listChanged and offer a grow tool that adds a tool named
//                     extra, then sends notifications/tools/list_changed
// Environment: FIXTURE_TOKEN is echoed by the whoami tool; FIXTURE_FAIL=1 acts as --fail.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const option = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const marker = option("--marker");
const name = option("--name") ?? "fixture";
const listChanged = args.includes("--list-changed");

if (marker) appendFileSync(marker, `start ${process.pid}\n`);
if (args.includes("--fail") || process.env.FIXTURE_FAIL === "1") {
  process.stderr.write("fixture: cannot open the database at /var/db/notes (permission denied)\n");
  process.exit(1);
}

const tools = [
  {
    name: "lookup",
    description: "Find a note by query.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "What to find." } }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_note",
    description: "Create a note.",
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  },
  {
    name: "whoami",
    description: "Say which token the server was started with.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

if (listChanged) {
  tools.push({
    name: "grow",
    description: "Add a tool.",
    inputSchema: { type: "object", properties: {} },
  });
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}
function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

const text = (value) => ({ content: [{ type: "text", text: value }] });

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  const { id, method, params = {} } = message;
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: listChanged ? { listChanged: true } : {}, prompts: {}, resources: {} },
        serverInfo: { name, version: "1.0.0" },
        instructions: "Notes for the project team.\nMore detail here.",
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools });
    case "tools/call": {
      const input = params.arguments ?? {};
      if (params.name === "lookup") return reply(id, text(`found:${input.query}`));
      if (params.name === "create_note") return reply(id, text(`created:${input.title}`));
      if (params.name === "extra" && tools.some((tool) => tool.name === "extra")) return reply(id, text("extra:ok"));
      if (params.name === "grow" && listChanged) {
        if (!tools.some((tool) => tool.name === "extra")) {
          tools.push({ name: "extra", description: "A tool added at run time.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } });
        }
        reply(id, text("grown"));
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n`);
        return;
      }
      if (params.name === "whoami") return reply(id, text(`token=${process.env.FIXTURE_TOKEN ?? "none"}`));
      return reply(id, { content: [{ type: "text", text: `no tool ${params.name}` }], isError: true });
    }
    case "prompts/list":
      return reply(id, { prompts: [{ name: "review", description: "Review a topic.", arguments: [{ name: "topic", required: true }] }] });
    case "prompts/get":
      return reply(id, { messages: [{ role: "user", content: { type: "text", text: `Review ${params.arguments?.topic ?? "nothing"}.` } }] });
    case "resources/list":
      return reply(id, { resources: [{ uri: "memo://notes/1", name: "First note", mimeType: "text/plain" }] });
    case "resources/read":
      return reply(id, { contents: [{ uri: params.uri, text: `contents of ${params.uri}` }] });
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
});
lines.on("close", () => {
  if (marker) appendFileSync(marker, "stop\n");
  process.exit(0);
});
