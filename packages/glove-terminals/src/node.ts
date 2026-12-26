// The web handler on Node's own HTTP server, for an application without a
// web framework.

import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";

export interface NodeListenerOptions {
  /** The origin of the addresses this server is reached at, such as `https://go.example.com`. From the request's `Host` when left out. */
  readonly origin?: string;
}

/** `createServer(nodeListener(createTerminalHandler({ … })))` */
export function nodeListener(handle: (request: Request) => Promise<Response>, { origin }: NodeListenerOptions = {}) {
  return async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
    const gone = new AbortController();
    outgoing.once("close", () => { gone.abort(); });
    try {
      const response = await handle(toRequest(incoming, origin, gone.signal));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body as NodeWebStream<Uint8Array>), outgoing, { signal: gone.signal });
      else outgoing.end();
    } catch (error) {
      // Somebody who left doesn't need a reply.
      if (gone.signal.aborted) return;
      console.error("A request for a terminal failed:", error);
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    }
  };
}

function toRequest(incoming: IncomingMessage, origin: string | undefined, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) for (const one of [value ?? []].flat()) headers.append(name, one);
  const method = incoming.method ?? "GET";
  const secure = "encrypted" in incoming.socket && incoming.socket.encrypted;
  const base = origin ?? `${secure ? "https" : "http"}://${incoming.headers.host ?? "localhost"}`;
  // An address that begins with two slashes would name another host.
  const url = new URL(base);
  const [path = "/", query = ""] = (incoming.url ?? "/").split(/\?(.*)/s);
  url.pathname = path;
  url.search = query;
  return new Request(url, {
    method, headers, signal,
    ...(method === "GET" || method === "HEAD" ? {} : { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half" }),
  } as RequestInit);
}
