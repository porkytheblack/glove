/**
 * NDJSON on the wire: one event per line. Decoding validates against the same
 * schemas the types come from; extra fields a newer writer added are dropped,
 * an unknown version or type is refused with a message that names it.
 */
import { EVENT_TYPES, EVENT_VERSION, eventSchemas, type LetherEvent, type LetherEventType } from "./schema.js";

export class EventDecodeError extends Error {
  override readonly name = "EventDecodeError";
}

const KNOWN: ReadonlySet<string> = new Set(EVENT_TYPES);

/** One line of NDJSON, newline included. JSON escapes any newline inside a string, so the line is whole. */
export function encodeEvent(event: LetherEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/** Parse and validate one line (a trailing newline is fine). Throws `EventDecodeError`. */
export function decodeEvent(input: string): LetherEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(input);
  } catch (cause) {
    throw new EventDecodeError(`Not a JSON line: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new EventDecodeError("An event must be a JSON object.");
  const record = raw as Record<string, unknown>;
  if (record.v !== EVENT_VERSION) {
    throw new EventDecodeError(`Unsupported event schema version ${JSON.stringify(record.v)}; this reader understands version ${EVENT_VERSION}.`);
  }
  if (typeof record.type !== "string" || !KNOWN.has(record.type)) {
    throw new EventDecodeError(`Unknown event type ${JSON.stringify(record.type)}.`);
  }
  const parsed = eventSchemas[record.type as LetherEventType].safeParse(record);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "(event)"}: ${issue.message}`).join("; ");
    throw new EventDecodeError(`Invalid ${record.type} event: ${issues}.`);
  }
  return parsed.data as LetherEvent;
}

/** True when `event` would survive `decodeEvent(encodeEvent(event))`. */
export function isValidEvent(event: unknown): event is LetherEvent {
  if (!event || typeof event !== "object") return false;
  const type = (event as { type?: unknown }).type;
  return typeof type === "string" && KNOWN.has(type) && eventSchemas[type as LetherEventType].safeParse(event).success;
}
