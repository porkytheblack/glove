// Hearing of changes while somebody has a terminal on their screen.

import type { TerminalObject } from "../terminal";

/** Over HTTP/1.1 a browser makes six connections to a host. The rest of the app needs some of them. */
const MOST_STREAMS = 3;
/** The host writes at least every 25 seconds, so a connection that is silent for longer has died. */
const SILENCE_MS = 60_000;

const streams = new Map<string, number>();

/**
 * How it ended. `over`: nothing changes any more. `closed`: connect again.
 * `refused`: read the terminal again first. `failed`: wait before the next
 * try. `none`: there is no stream to be had here, so ask now and then.
 */
export type Heard = "over" | "closed" | "refused" | "failed" | "none";

export interface Following {
  readonly address: string;
  /** The revision that is known already. */
  readonly seen: number;
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
  readonly heard: (terminal: TerminalObject) => void;
}

/** Listen on one connection until it ends. */
export async function listen({ address, seen, fetch: ask, signal, heard }: Following): Promise<Heard> {
  const host = URL.canParse(address) ? new URL(address).host : "";
  if ((streams.get(host) ?? 0) >= MOST_STREAMS) return "none";
  streams.set(host, (streams.get(host) ?? 0) + 1);
  const connection = new AbortController();
  const stop = () => { connection.abort(); };
  signal.addEventListener("abort", stop, { once: true });
  let silence = setTimeout(stop, SILENCE_MS);
  try {
    const response = await ask(address, {
      headers: { accept: "text/event-stream", "last-event-id": String(seen) }, credentials: "include", signal: connection.signal,
    });
    if (response.status === 204) return "over";
    if (!response.ok) return response.status >= 500 || response.status === 429 ? "failed" : "refused";
    const reader = response.body?.getReader();
    if (!reader) return "none";
    const text = new TextDecoder();
    for (let rest = ""; ;) {
      const { done, value } = await reader.read();
      if (done) return "closed";
      clearTimeout(silence);
      silence = setTimeout(stop, SILENCE_MS);
      const events = (rest + text.decode(value, { stream: true })).split(/\r?\n\r?\n/);
      rest = events.pop()!;
      for (const event of events) {
        const terminal = terminalIn(event);
        if (terminal) heard(terminal);
      }
    }
  } catch {
    return "failed";
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", stop);
    connection.abort();
    streams.set(host, streams.get(host)! - 1);
  }
}

function terminalIn(event: string): TerminalObject | undefined {
  const lines = event.split(/\r?\n/);
  if (!lines.some((line) => /^event: ?terminal$/.test(line))) return undefined;
  const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice("data:".length)).join("\n");
  try {
    return JSON.parse(data) as TerminalObject;
  } catch {
    return undefined;
  }
}

/** Wait, unless it is over before. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
