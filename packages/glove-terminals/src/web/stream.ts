// A terminal as it changes, as server-sent events.

import type { StoredTerminal, TerminalObject } from "../terminal";
import type { TerminalBackend } from "../terminals";

/** Proxies cut a connection on which nothing happens. */
const QUIET_MS = 25_000;
/** A client connects again by itself, and who may see what is decided again then. */
const LONGEST_MS = 10 * 60_000;

/** Whether nothing about it changes any more: it has ended, and no button is still being carried out. */
export function isOver(terminal: StoredTerminal): boolean {
  return terminal.withdrawn === true || (terminal.status !== "open" && !terminal.answers.some(({ action }) => action?.state === "pending" || action?.state === "running"));
}

export interface StreamOptions {
  readonly terminals: Pick<TerminalBackend, "watch">;
  /** The terminal for the person who follows it. */
  readonly read: () => Promise<TerminalObject>;
  /** The last revision the client has, when it says so. */
  readonly seen?: number;
  readonly signal?: AbortSignal;
  readonly failed: (error: unknown) => void;
}

/**
 * The whole object each time it changes, and once at the start unless the
 * client has it already. A change that this person doesn't see any of is not
 * sent.
 */
export function terminalStream(terminal: StoredTerminal, { terminals, read, seen, signal, failed }: StreamOptions): ReadableStream<Uint8Array> {
  const text = new TextEncoder();
  let stop = (): void => undefined;
  return new ReadableStream({
    start(controller) {
      let shown: string | undefined;
      let sending: Promise<void> = Promise.resolve();
      let stopped = false;
      const write = (line: string) => { if (!stopped) controller.enqueue(text.encode(line)); };
      const quiet = setInterval(() => { write(":\n\n"); }, QUIET_MS);
      const longest = setTimeout(() => { stop(); }, LONGEST_MS);
      const forget = terminals.watch(terminal, (now) => { send(now); });
      const send = (now: StoredTerminal) => {
        sending = sending.then(async () => {
          if (stopped) return;
          if (!now.withdrawn) {
            const object = await read();
            const { revision, ...rest } = object;
            const looks = JSON.stringify(rest);
            if (looks !== shown && !(shown === undefined && seen !== undefined && revision <= seen)) write(`event: terminal\nid: ${revision}\ndata: ${JSON.stringify(object)}\n\n`);
            shown = looks;
          }
          if (isOver(now)) stop();
        }).catch((error: unknown) => { failed(error); stop(); });
      };
      stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(quiet);
        clearTimeout(longest);
        forget();
        signal?.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {
          // The client has gone already.
        }
      };
      signal?.addEventListener("abort", stop, { once: true });
      write("retry: 3000\n\n");
      send(terminal);
      if (signal?.aborted) stop();
    },
    cancel() { stop(); },
  });
}
