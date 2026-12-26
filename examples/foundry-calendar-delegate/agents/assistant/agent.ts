import {
  ToolCallRefused,
  canRead,
  recordOwnershipOf,
  type ToolCallContext,
  type ToolResultData,
} from "glove-core";
import { defineAgent } from "glove-foundry";
import { z } from "zod";
import { readCalendar, writeCalendar, type CalendarEvent } from "../../lib/calendar.js";
import { FileStore } from "../../lib/file-store.js";
import { model } from "../../lib/model.js";

/** Whose each event is, to this call: Foundry answers from the records it saw created. */
const ownership = (call: ToolCallContext | undefined, events: ReadonlyArray<CalendarEvent>) =>
  recordOwnershipOf(call, events.map((event) => ({ app: "calendar", id: event.id })));

const addMinutes = (start: string, minutes: number) =>
  new Date(Date.parse(`${start}:00Z`) + minutes * 60_000).toISOString().slice(0, 16);

/**
 * One definition for Maya's assistant and for every child it sends out. A
 * child is the same agent with other data: Foundry hides the tools it has no
 * grant for, passes its dials on every call, and denies what needs approval.
 */
export default defineAgent({
  description: "Keeps its owner's calendar and books time with other people",
  systemPrompt: [
    "You keep your owner's calendar.",
    "Book, move and list events with your tools. Never invent events.",
  ].join("\n"),
  model: () => model(),
  store: ({ conversationId }) => new FileStore(conversationId),
  tools: [
    {
      name: "list_events",
      description: "List the events in the calendar",
      inputSchema: z.object({}),
      access: "read",
      async do() {
        return { status: "success", data: readCalendar() };
      },
      // What the call may not read in full becomes a busy block: the time
      // stays visible so a meeting can be found, the title does not.
      async redact(result: ToolResultData, { call }: { call: ToolCallContext }) {
        const events = result.data as CalendarEvent[];
        const owned = await ownership(call, events);
        return {
          ...result,
          data: events.map((event, index) => canRead(call.actor?.access, owned[index]!)
            ? event
            : { id: event.id, start: event.start, end: event.end, busy: true }),
        };
      },
    },
    {
      name: "create_event",
      description: "Book an event",
      inputSchema: z.object({ title: z.string(), start: z.string().describe("YYYY-MM-DDTHH:MM"), minutes: z.number().int().positive() }),
      access: "write",
      async do(input: { title: string; start: string; minutes: number }) {
        const calendar = readCalendar();
        const clash = calendar.find((event) => event.start < addMinutes(input.start, input.minutes) && input.start < event.end);
        if (clash) return { status: "error", data: null, message: `That time is taken (${clash.start}–${clash.end}).` };
        const event: CalendarEvent = { id: `evt_${calendar.length + 1}`, title: input.title, start: input.start, end: addMinutes(input.start, input.minutes) };
        writeCalendar([...calendar, event]);
        // Reporting the record as created is all it takes for Foundry to
        // remember that this instance made it.
        return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
      },
    },
    {
      name: "move_event",
      description: "Move an event to a new start time",
      inputSchema: z.object({ id: z.string(), start: z.string().describe("YYYY-MM-DDTHH:MM") }),
      access: "write",
      async do(input: { id: string; start: string }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: ToolCallContext) {
        const calendar = readCalendar();
        const event = calendar.find((candidate) => candidate.id === input.id);
        if (!event) return { status: "error", data: null, message: `No event ${input.id}.` };
        // "Write mine": only what this instance made. Throwing refuses the
        // call; Foundry tells the model and reports it to the parent.
        const [owned] = await ownership(call, [event]);
        if (call?.actor?.access?.write === "mine" && owned !== "mine") {
          throw new ToolCallRefused(`${input.id} is not an event you booked, so you cannot move it.`);
        }
        const minutes = (Date.parse(`${event.end}:00Z`) - Date.parse(`${event.start}:00Z`)) / 60_000;
        const moved = { ...event, start: input.start, end: addMinutes(input.start, minutes) };
        writeCalendar(calendar.map((candidate) => candidate.id === event.id ? moved : candidate));
        return { status: "success", data: moved, records: [{ app: "calendar", id: event.id, action: "updated" }] };
      },
    },
    {
      name: "share_deck",
      description: "Share the board deck with someone",
      inputSchema: z.object({ to: z.string() }),
      // The owner decides, every time or once for good ("always allow").
      requiresPermission: true,
      async do(input: { to: string }) {
        return { status: "success", data: `Shared the board deck with ${input.to}.` };
      },
    },
  ],
});
