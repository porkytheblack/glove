/** What the routes of the server share: bodies in, replies and event streams out. */
import type { IncomingMessage, ServerResponse } from "node:http";

export const MAX_BODY_BYTES = 1024 * 1024;

const HEARTBEAT_MS = 15_000;

/** One request, for the routes that have a module of their own. */
export interface ApiCall {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly url: URL;
  readonly method: string;
  /** The event streams that are open. The server ends them when it closes. */
  readonly streams: Set<ServerResponse>;
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

export async function readBytes(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw new RequestError(413, `Request body exceeds the ${maxBytes}-byte limit.`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson(
  request: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<unknown> {
  const body = await readBytes(request, maxBytes);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new RequestError(400, "Request body must be valid JSON.");
  }
}

/**
 * Writes to an event stream that may be over already: the server ends every
 * stream when it closes, and a client can leave at any time, while the
 * runtime goes on reporting. A write after the end would raise an error
 * nothing handles. Returns whether the stream is still open.
 */
export function writeStream(response: ServerResponse, chunk: string): boolean {
  if (response.writableEnded || response.destroyed) return false;
  response.write(chunk);
  return true;
}

/**
 * Answer with an event stream that stays open. `follow` writes what there is
 * and what comes, and returns what makes it stop. It is stopped once, when
 * the client leaves, the server closes, or `end` was called.
 */
export function eventStream(
  { request, response, streams }: Pick<ApiCall, "request" | "response" | "streams">,
  follow: (write: (chunk: string) => void, end: () => void) => () => void,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  streams.add(response);
  response.write(": glove-foundry\n\n");
  let closed = false;
  let stop: (() => void) | undefined;
  const close = (end = false): void => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    stop?.();
    streams.delete(response);
    if (end && !response.writableEnded) response.end();
  };
  // Ended without our close (the server shutting down): stop listening.
  const write = (chunk: string): void => {
    if (!closed && !writeStream(response, chunk)) close();
  };
  const heartbeat = setInterval(() => write(": heartbeat\n\n"), HEARTBEAT_MS);
  stop = follow(write, () => close(true));
  if (closed) stop();
  request.once("close", () => close());
  response.once("close", () => close());
}
