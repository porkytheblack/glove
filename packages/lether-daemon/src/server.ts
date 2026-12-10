/**
 * The HTTP+JSON API over Node's `http`.
 *
 * Every request passes, in order: the Host check, the Origin check, the
 * bearer token. Only then is the route looked at, so an unauthenticated
 * caller learns nothing about which sessions or routes exist. Bodies are
 * bounded, must be JSON, and are parsed with the zod schemas in `api.ts`.
 * Errors name what was wrong with the request but never echo its values.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { encodeEvent, type LetherEvent, type PendingInteraction, type Surface } from "lether";
import { z } from "zod";
import { cancelBody, createSessionBody, emptyBody, promptBody, respondBody } from "./api.js";
import { bearer, tokenMatches } from "./auth.js";
import { SessionError, type SessionManager } from "./sessions.js";

export interface ApiContext {
  token: string;
  /** Host header values to answer (lower case, with port). */
  hosts: ReadonlySet<string>;
  /** Origins a browser may call from; usually none. */
  origins: ReadonlySet<string>;
  maxBodyBytes: number;
  sessions: SessionManager;
  version: string;
  startedAt: string;
  /** Interval for SSE keep-alive comments. Default 15 s. */
  heartbeatMs?: number;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly headers: Record<string, string> = {}) {
    super(message);
  }
}

const SESSION_ID = /^s_[0-9a-f]{24}$/;
const REQUEST_ID = /^(?:approval|question)_\d{1,12}$/;

const BASE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (response.headersSent) {
    response.end();
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", "content-length": String(Buffer.byteLength(text)), ...headers });
  response.end(text);
}

async function readBody(request: IncomingMessage, max: number): Promise<unknown> {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > max) throw new HttpError(413, `The body is larger than ${max} bytes.`, { connection: "close" });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, `The body is larger than ${max} bytes.`, { connection: "close" });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const type = String(request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "Send the body as application/json.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "The body is not valid JSON.");
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  // Name the fields and what is wrong, never the values sent.
  const issues = parsed.error.issues.slice(0, 10).map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.message}`);
  throw new HttpError(400, `Invalid request: ${issues.join("; ")}.`);
}

/** What a client may see of a pending request: the call descriptor (raw input) stays in the daemon. */
function publicPending(request: PendingInteraction): Record<string, unknown> {
  if (request.kind === "question") return { ...request };
  const { call: _call, ...rest } = request;
  return rest;
}

function sessionId(raw: string): string {
  if (!SESSION_ID.test(raw)) throw new HttpError(404, "There is no such session.");
  return raw;
}

function seqParam(value: string | null | undefined, name: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (!/^\d{1,15}$/.test(value)) throw new HttpError(400, `${name} must be a non-negative integer.`);
  return Number(value);
}

/** The first `seq` still held, given the hub's history (which may lead with a drop marker). */
function firstHeld(history: ReadonlyArray<LetherEvent>, lastSeq: number): number {
  const head = history[0];
  if (!head) return lastSeq + 1;
  return head.type === "dropped" ? head.to + 1 : head.seq;
}

async function streamEvents(request: IncomingMessage, response: ServerResponse, surface: Surface, after: number, sse: boolean, heartbeatMs: number, release: () => void): Promise<void> {
  // Subscribe before reading history, so nothing published in between is missed; duplicates are skipped by seq.
  const iterator = surface.events.stream()[Symbol.asyncIterator]();
  const history = surface.events.history();
  let lastSent = after;
  let open = true;
  const write = async (event: LetherEvent): Promise<void> => {
    if (!open) return;
    const line = encodeEvent(event);
    const chunk = sse ? `id: ${event.seq}\ndata: ${line.trimEnd()}\n\n` : line;
    if (response.write(chunk)) return;
    // Both listeners go once either fires: a long stream to a slow client waits for drain many times.
    await new Promise<void>((resolveDrain) => {
      const done = (): void => {
        response.off("drain", done);
        response.off("close", done);
        resolveDrain();
      };
      response.on("drain", done);
      response.on("close", done);
    });
  };
  const stop = () => {
    if (!open) return;
    open = false;
    void iterator.return?.();
    release();
  };
  request.on("close", stop);
  response.on("close", stop);
  response.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": sse ? "text/event-stream; charset=utf-8" : "application/x-ndjson; charset=utf-8",
    connection: "keep-alive",
  });
  response.flushHeaders();
  const heartbeat = sse ? setInterval(() => { if (open) response.write(": keep-alive\n\n"); }, heartbeatMs) : undefined;
  heartbeat?.unref();
  try {
    const first = firstHeld(history, surface.events.lastSeq);
    if (after < first - 1) {
      // The client asked for events the bounded history no longer holds: say exactly which.
      const sample = history.find((event) => event.type !== "dropped") ?? history[0];
      await write({
        v: 1, type: "dropped", seq: first - 1, at: new Date().toISOString(), session: sample?.session ?? "",
        from: after + 1, to: first - 1, count: first - 1 - after,
      });
      lastSent = first - 1;
    }
    for (const event of history) {
      if (event.type === "dropped" || event.seq <= lastSent) continue;
      await write(event);
      lastSent = event.seq;
    }
    while (open) {
      const next = await iterator.next();
      if (next.done) break;
      const event = next.value;
      if (event.seq <= lastSent) continue;
      await write(event);
      lastSent = event.seq;
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    stop();
    if (!response.writableEnded) response.end();
  }
}

export function createApiHandler(context: ApiContext): (request: IncomingMessage, response: ServerResponse) => void {
  const { sessions } = context;

  const route = async (request: IncomingMessage, response: ServerResponse, url: URL, cors: Record<string, string>): Promise<void> => {
    const method = request.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean);
    const reply = (status: number, body: unknown) => send(response, status, body, cors);

    if (parts.length === 1 && parts[0] === "health") {
      if (method !== "GET") throw new HttpError(405, "Use GET.", { allow: "GET" });
      // Deliberately nothing about sessions or roots.
      return reply(200, { ok: true, version: context.version, startedAt: context.startedAt });
    }
    if (parts[0] !== "sessions") throw new HttpError(404, "Not found.");

    if (parts.length === 1) {
      if (method === "POST") {
        const body = parse(createSessionBody, await readBody(request, context.maxBodyBytes));
        const info = await sessions.create({
          root: body.root,
          ...(body.model ? { model: body.model } : {}),
          ...(body.mode ? { mode: body.mode } : {}),
          ...(body.trust ? { trust: body.trust } : {}),
          ...(body.resume ? { resume: body.resume } : {}),
          ...(body.label ? { label: body.label } : {}),
          ...(body.maxTurns !== undefined ? { maxTurns: body.maxTurns } : {}),
        });
        return reply(201, info);
      }
      if (method === "GET") {
        const label = url.searchParams.get("label");
        return reply(200, { sessions: sessions.list(label ? { label } : {}) });
      }
      throw new HttpError(405, "Use GET or POST.", { allow: "GET, POST" });
    }

    const id = sessionId(parts[1]!);
    const tail = parts.slice(2);

    if (tail.length === 0) {
      if (method === "GET") return reply(200, sessions.get(id));
      if (method === "DELETE") {
        sessions.get(id);
        await sessions.close(id);
        return reply(200, { closed: true });
      }
      throw new HttpError(405, "Use GET or DELETE.", { allow: "GET, DELETE" });
    }

    const action = tail[0];
    if (action === "prompt" && tail.length === 1) {
      if (method !== "POST") throw new HttpError(405, "Use POST.", { allow: "POST" });
      const body = parse(promptBody, await readBody(request, context.maxBodyBytes));
      const started = sessions.prompt(id, body.prompt, { ...(body.queue ? { queue: true } : {}) });
      if (!body.wait) return reply(202, { turn: started.turn, queued: started.queued });
      return reply(200, await started.done);
    }
    if (action === "turns" && tail.length === 2) {
      if (method !== "GET") throw new HttpError(405, "Use GET.", { allow: "GET" });
      const turn = seqParam(tail[1], "turn")!;
      const outcome = sessions.outcome(id, turn);
      if (!outcome) throw new HttpError(404, `Turn ${turn} is not one this session holds.`);
      if (url.searchParams.get("wait") === "1") return reply(200, await outcome);
      const settled = await Promise.race([outcome, Promise.resolve(undefined)]);
      return reply(200, settled ?? { turn, status: "running" });
    }
    if (action === "interrupt" && tail.length === 1) {
      if (method !== "POST") throw new HttpError(405, "Use POST.", { allow: "POST" });
      parse(emptyBody, await readBody(request, context.maxBodyBytes));
      return reply(200, sessions.interrupt(id));
    }
    if (action === "pending" && tail.length === 1) {
      if (method !== "GET") throw new HttpError(405, "Use GET.", { allow: "GET" });
      return reply(200, { pending: sessions.pending(id).map(publicPending) });
    }
    if (action === "interactions" && tail.length === 2) {
      if (method !== "POST") throw new HttpError(405, "Use POST.", { allow: "POST" });
      const requestId = tail[1]!;
      if (!REQUEST_ID.test(requestId)) throw new HttpError(404, "There is no such request.");
      const body = parse(respondBody, await readBody(request, context.maxBodyBytes));
      const result = sessions.surface(id).interactions.respond(requestId, body);
      if (!result.ok) throw new HttpError(result.error.startsWith("There is no open request") ? 404 : 400, result.error);
      return reply(200, { ok: true });
    }
    if (action === "interactions" && tail.length === 3 && tail[2] === "cancel") {
      if (method !== "POST") throw new HttpError(405, "Use POST.", { allow: "POST" });
      const requestId = tail[1]!;
      if (!REQUEST_ID.test(requestId)) throw new HttpError(404, "There is no such request.");
      const body = parse(cancelBody, await readBody(request, context.maxBodyBytes));
      const result = sessions.surface(id).interactions.cancel(requestId, body.reason);
      if (!result.ok) throw new HttpError(404, result.error);
      return reply(200, { ok: true });
    }
    if (action === "events" && tail.length === 1) {
      if (method !== "GET") throw new HttpError(405, "Use GET.", { allow: "GET" });
      const fromHeader = request.headers["last-event-id"];
      const after = seqParam(url.searchParams.get("after"), "after") ?? seqParam(typeof fromHeader === "string" ? fromHeader : undefined, "Last-Event-ID") ?? 0;
      const format = url.searchParams.get("format");
      const sse = format === "sse" || (format !== "ndjson" && String(request.headers.accept ?? "").includes("text/event-stream"));
      const surface = sessions.surface(id);
      const release = sessions.holdStream(id);
      for (const [name, value] of Object.entries(cors)) response.setHeader(name, value);
      await streamEvents(request, response, surface, after, sse, context.heartbeatMs ?? 15_000, release);
      return;
    }
    throw new HttpError(404, "Not found.");
  };

  return (request, response) => {
    void (async () => {
      let cors: Record<string, string> = {};
      try {
        const host = String(request.headers.host ?? "").toLowerCase();
        if (!context.hosts.has(host)) throw new HttpError(421, "This daemon does not answer to that Host.");
        const origin = request.headers.origin;
        if (origin !== undefined) {
          if (typeof origin !== "string" || !context.origins.has(origin)) throw new HttpError(403, "Requests from a web page are not allowed.");
          cors = { "access-control-allow-origin": origin, vary: "Origin" };
          if (request.method === "OPTIONS") {
            response.writeHead(204, {
              ...BASE_HEADERS, ...cors,
              "access-control-allow-methods": "GET, POST, DELETE",
              "access-control-allow-headers": "authorization, content-type, last-event-id",
              "access-control-max-age": "600",
            });
            response.end();
            return;
          }
        }
        if (!tokenMatches(context.token, bearer(request.headers.authorization))) {
          throw new HttpError(401, "A valid bearer token is required.", { "www-authenticate": 'Bearer realm="letherd"' });
        }
        const url = new URL(request.url ?? "/", "http://letherd.invalid");
        await route(request, response, url, cors);
      } catch (cause) {
        if (cause instanceof HttpError) {
          send(response, cause.status, { error: cause.message }, { ...cors, ...cause.headers });
          return;
        }
        if (cause instanceof SessionError) return send(response, cause.status, { error: cause.message }, cors);
        send(response, 500, { error: "The daemon failed to handle the request." }, cors);
      }
    })();
  };
}
