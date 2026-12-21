import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dataPath } from "./paths.js";

/**
 * Maya's calendar: a JSON file standing in for Google Calendar. Note what an
 * event does not carry: who made it. Foundry keeps that (the application's
 * `recordOwners`), from the records `create_event` reports as created.
 */
export interface CalendarEvent {
  readonly id: string;
  readonly title: string;
  readonly start: string;
  readonly end: string;
}

const file = () => dataPath("calendar.json");

export function readCalendar(): CalendarEvent[] {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as CalendarEvent[];
  } catch {
    return [];
  }
}

export function writeCalendar(events: ReadonlyArray<CalendarEvent>): void {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(events, null, 2));
}

/** Maya's own week, made in her calendar app: no instance claims these. */
export const MAYAS_WEEK: ReadonlyArray<CalendarEvent> = [
  { id: "evt_board", title: "Board prep with Priya", start: "2027-01-05T09:00", end: "2027-01-05T11:00" },
  { id: "evt_doctor", title: "Doctor's appointment", start: "2027-01-05T13:00", end: "2027-01-05T14:00" },
];
