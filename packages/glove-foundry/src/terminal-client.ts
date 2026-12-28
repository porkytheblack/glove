/** `client.terminals`: the terminals of every agent, over the routes in `terminal-api.ts`. */
import type { StoredFile, StoredTerminal } from "glove-terminals";
import { posted, readFound, readResponse, type Send } from "./client-io.js";
import type { FoundryTerminal, FoundryTerminals } from "./terminals.js";

/** How long to wait before following a terminal again after the connection broke, the first time and at most. */
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;

export function terminalsOver(send: Send): FoundryTerminals {
  const at = (id: string, ...part: ReadonlyArray<string>) => ["/api/terminals", ...[id, ...part].map(encodeURIComponent)].join("/");
  /** What a reply says of a terminal that has to be there. */
  const of = async <T>(id: string, response: Response): Promise<T> => {
    const found = await readFound<T>(response);
    if (found === undefined) throw unknownTerminal(id);
    return found;
  };
  return {
    async list(filter = {}) {
      const query = new URLSearchParams();
      for (const [name, value] of Object.entries(filter)) if (typeof value === "string") query.set(name, value);
      return readResponse(await send(`/api/terminals${query.size ? `?${query}` : ""}`));
    },
    get: async (id) => readFound(await send(at(id))),
    async find(token) {
      const terminal = await readFound<FoundryTerminal>(await send("/api/terminals/find", posted({ token })));
      return terminal && { terminal, url: terminal.url };
    },
    read: async (id, reader) => of(id, await send(at(id, "read"), posted({ reader }))),
    act: async (id, request, reader) => of(id, await send(at(id, "acts"), posted({ ...request, reader }))),
    watch(terminal, listener) {
      const stopped = new AbortController();
      void follow(terminal, (after) => send(`${at(terminal.id, "stream")}?after=${after}`, { signal: stopped.signal }), listener, stopped.signal);
      return () => { stopped.abort(); };
    },
    async keepFile(id, { bytes, name, type }, { access, by }) {
      return of(id, await send(at(id, "files"), {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-terminal-file": inHeader({ name, type }), "x-terminal-reader": inHeader({ access, by }) },
        body: bytes as Uint8Array<ArrayBuffer>,
      }));
    },
    async readFile(id, file) {
      const response = await send(at(id, "files", file));
      if (!response.ok) return await readFound<never>(response) ?? null;
      const about = JSON.parse(decodeURIComponent(response.headers.get("x-terminal-file") ?? "")) as Pick<StoredFile, "name" | "type">;
      return { ...about, bytes: new Uint8Array(await response.arrayBuffer()) };
    },
    async close(id) {
      const { closed } = await readResponse<{ readonly closed: boolean }>(await send(at(id, "close"), { method: "POST" }));
      return closed;
    },
    async withdraw(id) {
      const { withdrawn } = await readResponse<{ readonly withdrawn: boolean }>(await send(at(id, "withdraw"), { method: "POST" }));
      return withdrawn;
    },
  };
}

/** The same error the runtime's own terminals give, which a link handler knows by its name. */
function unknownTerminal(id: string): Error {
  return Object.assign(new Error(`There is no terminal "${id}".`), { name: "UnknownTerminalError" });
}

const inHeader = (value: unknown): string => encodeURIComponent(JSON.stringify(value));

/** Tell `listener` of every change, over a stream that is opened again whenever it ends. */
async function follow(
  { revision }: Pick<StoredTerminal, "revision">,
  open: (after: number) => Promise<Response>,
  listener: (terminal: StoredTerminal) => void,
  stopped: AbortSignal,
): Promise<void> {
  let seen = revision;
  let wait = FIRST_WAIT_MS;
  while (!stopped.aborted) {
    const response = await open(seen).catch(() => undefined);
    // It isn't there, or no more. Asking again would find nothing either.
    if (response?.status === 404) return;
    if (response?.ok && response.body) {
      wait = FIRST_WAIT_MS;
      for await (const terminal of terminalsIn(response.body)) {
        if (stopped.aborted) return;
        if (terminal.revision <= seen) continue;
        seen = terminal.revision;
        listener(terminal);
      }
    }
    await pause(wait, stopped);
    wait = Math.min(wait * 2, LONGEST_WAIT_MS);
  }
}

/** The terminals an event stream brings, until it ends or breaks. */
async function* terminalsIn(body: ReadableStream<Uint8Array>): AsyncGenerator<StoredTerminal> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }) as const);
    if (done) return;
    text += decoder.decode(value, { stream: true });
    const events = text.split("\n\n");
    text = events.pop()!;
    for (const event of events) {
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (data) yield JSON.parse(data.slice("data: ".length)) as StoredTerminal;
    }
  }
}

function pause(ms: number, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const over = () => {
      clearTimeout(timer);
      stopped.removeEventListener("abort", over);
      resolve();
    };
    const timer = setTimeout(over, ms);
    stopped.addEventListener("abort", over);
    if (stopped.aborted) over();
  });
}
