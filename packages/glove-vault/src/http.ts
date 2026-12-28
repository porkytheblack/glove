// The owner's part of a vault over HTTP: a handler for the server that has the
// vault, and the same methods again for the owner's devices and for programs
// of yours in other places. A secret only goes over it sealed. Everything
// else can be read on the way, so it belongs behind https and your sign-in.

import { isPlainObject } from "./canonical.js";
import { isVaultError, VaultError, type VaultProblem } from "./errors.js";
import type { VaultErrorCode, VaultEvent } from "./protocol.js";
import { unref } from "./timers.js";
import type { OwnerAccess } from "./vault.js";

type Method = Exclude<keyof OwnerAccess, "watch">;
type Shape = "text" | "object" | "objects" | "maybe";

/** What each method takes, by the names it is sent under. */
const METHODS: { readonly [M in Method]: Readonly<Record<string, Shape>> } = {
  items: {}, item: { id: "text" }, putItem: { item: "object" }, deleteItem: { id: "text" },
  saves: {}, completeSave: { save: "object" }, declineSave: { id: "text" },
  releases: { filter: "maybe" }, release: { id: "text" }, answer: { answer: "object" }, decide: { release: "text", decision: "object", by: "maybe" },
  grants: {}, putGrant: { grant: "object" }, deleteGrant: { id: "text" },
  keyholders: {}, addKeyholder: { keyholder: "objects" }, removeKeyholder: { removal: "object" },
  keyService: {}, executorKey: {}, log: { options: "maybe" },
};
/** Where the events come from. */
const EVENTS = "events";

// ─── The server ───────────────────────────────────────────────────────────────

export interface VaultHttpAccess {
  readonly vault: OwnerAccess;
  /**
   * Who says yes or no with `decide`, for the log: your own id for them, and
   * how, such as `app`. `"as sent"` believes the request, which is right only
   * when a program of yours sends it.
   */
  readonly by: { readonly id: string; readonly via?: string } | "as sent";
}

export interface VaultHandlerOptions {
  /** Whose vault this request may use, once you know who sent it. Undefined refuses the request. */
  readonly access: (request: Request) => VaultHttpAccess | undefined | Promise<VaultHttpAccess | undefined>;
  /** Other web sites of yours whose pages may use it, such as `https://app.example.com`. */
  readonly origins?: ReadonlyArray<string>;
  /** The most that one request may hold, in bytes. 1 MB when left out. */
  readonly maxBytes?: number;
  /** Told of requests that failed here. Printed when left out. */
  readonly failed?: (error: unknown) => void;
}

const MOST_BYTES = 1024 * 1024;
const BEAT_EVERY = 25_000;
/** Then the stream ends, and the device opens another. Somebody who signed out in between gets none. */
const STREAM_FOR = 10 * 60_000;

/**
 * Answers `POST <address>/<method>` and the event stream `GET <address>/events`,
 * at any address. For servers that speak web requests and responses.
 */
export function createVaultHandler(options: VaultHandlerOptions): (request: Request) => Promise<Response> {
  const { access, maxBytes = MOST_BYTES, failed = (error) => console.error("glove-vault:", error) } = options;
  const origins = new Set(options.origins?.map((site) => new URL(site).origin));

  const answer = async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    const name = new URL(request.url).pathname.split("/").filter(Boolean).at(-1) ?? "";
    const takes = Object.hasOwn(METHODS, name) ? METHODS[name as Method] : undefined;
    if (!takes && name !== EVENTS) return refused(404, "failed", "There is nothing here.");
    if (request.method !== (takes ? "POST" : "GET")) return refused(405, "failed", "This address doesn't take that.");
    // Another site's page could send a request in the name of whoever is signed in here. It can't send this type without asking.
    if (takes && !/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return refused(415, "failed", "Send this as application/json.");
    if (takes && !isOwnPage(request, origins)) return refused(403, "no_access", "This has to come from a page of the application.");

    const allowed = await access(request);
    if (!allowed) return refused(401, "no_access", "Sign in first.");
    if (!takes) return events(allowed.vault, request.signal);

    const text = await bodyOf(request, maxBytes);
    if (text === undefined) return refused(413, "failed", "This is more than can be sent at once.");
    const given = argumentsIn(text, takes);
    if (!given) return refused(400, "failed", "The request isn't complete.");
    if (name === "decide" && allowed.by !== "as sent") {
      const { id, via = (given[2] as { readonly via?: unknown } | undefined)?.via ?? "app" } = allowed.by;
      given[2] = { id, via };
    }
    const method = allowed.vault[name as Method] as (...given: ReadonlyArray<unknown>) => Promise<unknown>;
    return json(200, { result: await method.apply(allowed.vault, given) });
  };

  return async (request) => {
    let response: Response;
    try {
      response = await answer(request);
    } catch (error) {
      if (isVaultError(error)) {
        response = refused(statusOf(error.code), error.code, error.message);
      } else {
        failed(error);
        response = refused(500, "failed", "Something went wrong here. Try again.");
      }
    }
    response.headers.set("cache-control", "no-store");
    response.headers.set("x-content-type-options", "nosniff");
    response.headers.append("vary", "origin");
    const origin = request.headers.get("origin");
    if (origin !== null && origins.has(origin)) {
      response.headers.set("access-control-allow-origin", origin);
      response.headers.set("access-control-allow-credentials", "true");
      if (request.method === "OPTIONS") {
        response.headers.set("access-control-allow-methods", "GET, POST");
        response.headers.set("access-control-allow-headers", "content-type, authorization");
        response.headers.set("access-control-max-age", "600");
      }
    }
    return response;
  };
}

/** Whether a page of the application sent it, or something that isn't a browser. */
function isOwnPage(request: Request, origins: ReadonlySet<string>): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null && origins.has(origin)) return true;
  // The server may be known by another address outside than the one in the request, so a browser's own word comes first.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin" || site === "none";
  return origin === null || origin === new URL(request.url).origin;
}

async function bodyOf(request: Request, maxBytes: number): Promise<string | undefined> {
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of chunksOf(request.body)) {
    size += chunk.length;
    if (size > maxBytes) return undefined;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/** The arguments in their order, or nothing when one is missing or something else. */
function argumentsIn(text: string, takes: Readonly<Record<string, Shape>>): unknown[] | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text || "{}");
  } catch {
    return undefined;
  }
  if (!isPlainObject(body)) return undefined;
  const given: unknown[] = [];
  for (const [name, shape] of Object.entries(takes)) {
    const value = Object.hasOwn(body, name) ? body[name] : undefined;
    const fits = shape === "text" ? typeof value === "string"
      : shape === "maybe" ? value === undefined || isPlainObject(value)
      : isPlainObject(value) || (shape === "objects" && Array.isArray(value));
    if (!fits) return undefined;
    given.push(value);
  }
  return given;
}

function events(vault: OwnerAccess, signal: AbortSignal): Response {
  const encoder = new TextEncoder();
  let stop!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (text: string) => { if (open) controller.enqueue(encoder.encode(text)); };
      const unwatch = vault.watch((event) => send(`data: ${JSON.stringify(event)}\n\n`), { open: true });
      const beat = setInterval(() => send(": still here\n\n"), BEAT_EVERY);
      const close = () => {
        stop();
        controller.close();
      };
      const end = setTimeout(close, STREAM_FOR);
      unref(beat);
      unref(end);
      stop = () => {
        open = false;
        unwatch();
        clearInterval(beat);
        clearTimeout(end);
        signal.removeEventListener("abort", close);
      };
      signal.addEventListener("abort", close);
      // A first word, so that whatever stands in between passes the headers on.
      send(": hello\n\n");
      if (signal.aborted) close();
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no" } });
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function refused(status: number, code: VaultErrorCode | VaultProblem, message: string): Response {
  return json(status, { error: { code, message } });
}

function statusOf(code: VaultErrorCode | VaultProblem): number {
  if (code.startsWith("no_such_")) return 404;
  if (code === "vault_changed" || code === "release_over") return 409;
  return code === "executor_unavailable" ? 503 : 400;
}

// ─── The owner's device, or another program ───────────────────────────────────

export interface VaultClientOptions {
  /** Where `createVaultHandler` answers, such as `/api/vault`. */
  readonly url: string;
  /** Sends the requests, for example with a header that says who you are. A page's own `fetch` when left out, which sends its cookies. */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** How long to wait before the stream is opened again, the first time and at most. */
const AGAIN = 1000;
const AGAIN_AT_MOST = 30_000;

/** The vault's methods for its owner, from wherever they are. */
export function createVaultClient({ url, fetch: send = (address, init) => fetch(address, init) }: VaultClientOptions): OwnerAccess {
  const base = url.replace(/\/+$/, "");

  const call = async (method: string, given: ReadonlyArray<unknown>): Promise<unknown> => {
    const body = JSON.stringify(Object.fromEntries(Object.keys(METHODS[method as Method]).map((name, at) => [name, given[at]])));
    const response = await send(`${base}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => undefined);
    const said = await response?.json().catch(() => undefined) as { readonly result?: unknown; readonly error?: { readonly code: VaultProblem; readonly message: string } } | undefined;
    if (response?.ok && isPlainObject(said)) return said.result;
    const error = isPlainObject(said) && isPlainObject(said.error) ? said.error : undefined;
    throw new VaultError(error?.code ?? "unreachable", error?.message ?? "The vault can't be reached now.");
  };

  const methods = Object.fromEntries(Object.keys(METHODS).map((method) => [method, (...given: ReadonlyArray<unknown>) => call(method, given)]));
  return {
    ...methods as unknown as Omit<OwnerAccess, "watch">,
    watch(listener, { open = false } = {}) {
      const stopped = new AbortController();
      void follow(
        () => send(`${base}/${EVENTS}`, { signal: stopped.signal }),
        (event) => { if (event.type !== "open" || open) void Promise.resolve().then(() => listener(event)).catch((error: unknown) => console.error("glove-vault:", error)); },
        stopped.signal,
      );
      return () => stopped.abort();
    },
  };
}

/** Read the stream, and open it again whenever it ends. */
async function follow(open: () => Promise<Response>, tell: (event: VaultEvent) => void, stopped: AbortSignal): Promise<void> {
  for (let wait = AGAIN; !stopped.aborted; wait = Math.min(wait * 2, AGAIN_AT_MOST)) {
    const response = await open().catch(() => undefined);
    if (response?.ok && response.body) {
      for await (const event of eventsIn(response.body)) {
        if (stopped.aborted) return;
        wait = AGAIN;
        tell(event);
      }
    } else {
      await response?.body?.cancel().catch(() => {});
    }
    await pause(wait, stopped);
  }
}

async function* eventsIn(body: ReadableStream<Uint8Array>): AsyncGenerator<VaultEvent> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const chunk of chunksOf(body)) {
      text += decoder.decode(chunk, { stream: true });
      const parts = text.split("\n\n");
      text = parts.pop()!;
      for (const part of parts) if (part.startsWith("data: ")) yield JSON.parse(part.slice("data: ".length)) as VaultEvent;
    }
  } catch {
    // The connection broke. It is opened again.
  }
}

/** Not every browser lets a loop go over a stream by itself. */
async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    // Ends the request when whoever reads doesn't want the rest.
    await reader.cancel().catch(() => {});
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
