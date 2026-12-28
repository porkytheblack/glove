// A web server on this computer that remembers what it was sent.

import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

export interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

export interface Site {
  readonly origin: string;
  readonly port: number;
  readonly received: Received[];
}

export type Answer = (request: Received, response: ServerResponse) => void;

/** Closed when the test ends. */
export async function startSite(t: Pick<TestContext, "after">, answer: Answer = (_, response) => void response.end("ok")): Promise<Site> {
  const received: Received[] = [];
  const listener: RequestListener = (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const seen = { method: request.method!, url: request.url!, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
      received.push(seen);
      answer(seen, response);
    });
  };
  const server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  t.after(() => new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  }));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://localhost:${port}`, port, received };
}
