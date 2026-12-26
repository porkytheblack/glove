import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ToolCallRefused,
  canRead,
  permissionKey,
  recordOwnershipOf,
  type Message,
  type ModelAdapter,
  type ModelPromptResult,
  type PermissionStatus,
  type PromptRequest,
  type RecordStamp,
  type StoreAdapter,
  type TokenConsumptionCounter,
  type ToolCallContext,
} from "glove-core";
import { z } from "zod";
import { defineAgent } from "../../../../src/index.js";
import { eventText } from "../../delegation-scripted.js";

const directory = () => {
  const dir = process.env.FOUNDRY_TEST_MULTIPLAYER_DIR!;
  mkdirSync(dir, { recursive: true });
  return dir;
};

interface Saved { messages: Message[]; permissions: Record<string, PermissionStatus>; tokens: number; turns: number }

/** Transcripts and permissions on disk, so the test can grant ahead of a run. */
class FileStore implements StoreAdapter {
  readonly identifier: string;
  private readonly file: string;
  constructor(conversationId: string) {
    this.identifier = conversationId;
    this.file = join(directory(), `${Buffer.from(conversationId).toString("hex")}.json`);
  }
  private read(): Saved {
    try { return JSON.parse(readFileSync(this.file, "utf8")) as Saved; } catch { return { messages: [], permissions: {}, tokens: 0, turns: 0 }; }
  }
  private change(edit: (saved: Saved) => void): void {
    const saved = this.read();
    edit(saved);
    writeFileSync(this.file, JSON.stringify(saved));
  }
  async getMessages() { return this.read().messages; }
  async appendMessages(messages: Message[]) { this.change((saved) => { saved.messages.push(...messages); }); }
  async getTokenCount() { return this.read().tokens; }
  async addTokens(args: TokenConsumptionCounter) { this.change((saved) => { saved.tokens += args.tokens_in + args.tokens_out; }); }
  async getTurnCount() { return this.read().turns; }
  async incrementTurn() { this.change((saved) => { saved.turns++; }); }
  async resetCounters() { this.change((saved) => { saved.tokens = 0; saved.turns = 0; }); }
  async getPermission(toolName: string, input?: unknown) { return this.read().permissions[permissionKey(toolName, input)] ?? "unset"; }
  async setPermission(toolName: string, status: PermissionStatus, input?: unknown) {
    this.change((saved) => {
      const key = permissionKey(toolName, input);
      if (status === "unset") delete saved.permissions[key];
      else saved.permissions[key] = status;
    });
  }
}

interface CalendarEvent { id: string; title: string; stamp?: RecordStamp }
const calendarFile = () => join(directory(), "calendar.json");
const readCalendar = (): CalendarEvent[] => {
  try { return JSON.parse(readFileSync(calendarFile(), "utf8")) as CalendarEvent[]; } catch { return []; }
};
const writeCalendar = (events: CalendarEvent[]) => writeFileSync(calendarFile(), JSON.stringify(events));

type Step = { say: string } | { call: string; input: Record<string, unknown> };

/** Picks a step from the last message; after a tool, answers with the results as JSON. */
class Model implements ModelAdapter {
  readonly name = "multiplayer-fixture";
  setSystemPrompt(): void {}
  async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    const last = [...request.messages].reverse().find((message) => !message.framework_context || message.framework_context === "event")!;
    if (last.tool_results?.length) return reply({ sender: "agent", text: JSON.stringify(last.tool_results.map((item) => item.result)) });
    const text = eventText(last);
    const offered = (request.tools ?? []).map((tool) => tool.name);
    const reports = request.messages.some((message) => message.text.includes("<reports "));
    if (text.startsWith("<mesh-message")) {
      // What a peer's message lets this instance use, for the test to read.
      const from = /from="([^"]+)"/.exec(text)?.[1];
      appendFileSync(join(directory(), "mesh-seen.jsonl"), `${JSON.stringify({ from, offered })}\n`);
      return reply({ sender: "agent", text: "noted" });
    }
    const step: Step =
      text === "tools?" ? { say: JSON.stringify({ offered, reports }) }
      : text.startsWith("message ") ? { call: "glove_mesh_send_message", input: { to: text.slice(8), content: "what can you do?" } }
      : text.startsWith("book ") ? { call: "create_event", input: { title: text.slice(5) } }
      : text === "list" ? { call: "list_events", input: {} }
      : text.startsWith("edit ") ? { call: "edit_event", input: { id: text.slice(5), title: "Moved" } }
      : text === "send the deck" ? { call: "share_deck", input: { to: "sam" } }
      : text.startsWith("tell ") ? { call: "glove_foundry_report", input: { summary: "Sam asked for something", quote: text.slice(5) } }
      : { say: `ok: ${text}` };
    if ("say" in step) return reply({ sender: "agent", text: step.say });
    return reply({ sender: "agent", text: "", tool_calls: [{ id: `call-${Date.now()}`, tool_name: step.call, input_args: step.input }] });
  }
}

function reply(message: Message): ModelPromptResult {
  return { messages: [message], tokens_in: 1, tokens_out: 1 };
}

// Who made each event comes from Foundry's record owner store, which claims
// what create_event reports as created; an old event may carry a stamp instead.
const owned = (call: ToolCallContext | undefined, events: ReadonlyArray<CalendarEvent>) =>
  recordOwnershipOf(call, events.map((event) => ({ app: "calendar", id: event.id })), events.map((event) => event.stamp));

export default defineAgent({
  description: "Keeps a calendar for its owner",
  store: ({ conversationId }) => new FileStore(conversationId),
  tools: [
    {
      name: "create_event",
      description: "Create a calendar event",
      inputSchema: z.object({ title: z.string() }),
      access: "write",
      async do(input: { title: string }, _d: unknown, _g: unknown, _s: unknown, _sel: unknown, call?: ToolCallContext) {
        const event: CalendarEvent = { id: `evt_${readCalendar().length + 1}`, title: input.title };
        writeCalendar([...readCalendar(), event]);
        return { status: "success" as const, data: { event, actor: call?.actor }, records: [{ app: "calendar", id: event.id, action: "created" as const }] };
      },
    },
    {
      name: "list_events",
      description: "List calendar events",
      inputSchema: z.object({}),
      access: "read",
      async do() { return { status: "success" as const, data: readCalendar() }; },
      // Not mine: busy time, no title.
      async redact(result: { status: "success" | "error" | "aborted"; data: unknown }, { call }: { call: ToolCallContext }) {
        const all = result.data as CalendarEvent[];
        const ownership = await owned(call, all);
        const events = all.map((event, index) => canRead(call.actor?.access, ownership[index]!)
          ? { id: event.id, title: event.title }
          : { id: event.id, busy: true });
        return { ...result, data: events };
      },
    },
    {
      name: "edit_event",
      description: "Edit a calendar event",
      inputSchema: z.object({ id: z.string(), title: z.string() }),
      access: "write",
      async do(input: { id: string; title: string }, _d: unknown, _g: unknown, _s: unknown, _sel: unknown, call?: ToolCallContext) {
        const event = readCalendar().find((candidate) => candidate.id === input.id);
        if (!event) return { status: "error" as const, data: null, message: "No such event." };
        if (call?.actor?.access?.write === "mine" && (await owned(call, [event]))[0] !== "mine") throw new ToolCallRefused(`Event ${input.id} is not yours to edit.`);
        writeCalendar(readCalendar().map((candidate) => candidate.id === input.id ? { ...candidate, title: input.title } : candidate));
        return { status: "success" as const, data: "edited" };
      },
    },
    {
      name: "share_deck",
      description: "Share the board deck",
      inputSchema: z.object({ to: z.string() }),
      requiresPermission: true,
      async do() { return { status: "success" as const, data: "shared" }; },
    },
  ],
  model: () => new Model(),
  // A peer marked trusted in its data talks freely; anyone else may only
  // make this instance read its calendar.
  mesh: {
    link: (_self, peer) => peer.context.trusted === true ? undefined : { access: { list_events: { read: "all" } } },
  },
  systemPrompt: "Fixture assistant",
});
