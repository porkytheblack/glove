import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/mcp/server.mjs");

export function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "lether-mcp-home-"));
}

export function markerFile(): string {
  return join(mkdtempSync(join(tmpdir(), "lether-mcp-marker-")), "marker.log");
}

/** A stdio definition that runs the fixture with node. */
export function stdioServer(marker: string, extra: { args?: string[]; env?: Record<string, string>; description?: string } = {}): Record<string, unknown> {
  return {
    command: process.execPath,
    args: [FIXTURE, "--marker", marker, ...(extra.args ?? [])],
    ...(extra.env ? { env: extra.env } : {}),
    ...(extra.description ? { description: extra.description } : {}),
  };
}

export function writeUserConfig(home: string, servers: Record<string, unknown>): void {
  mkdirSync(join(home, ".lether"), { recursive: true });
  writeFileSync(join(home, ".lether", "mcp.json"), JSON.stringify({ mcpServers: servers }, null, 2));
}

/** Lines the fixture wrote to its marker: "start <pid>", "stop". */
export function markerLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
}

export function starts(path: string): number {
  return markerLines(path).filter((line) => line.startsWith("start")).length;
}

export function pids(path: string): number[] {
  return markerLines(path).filter((line) => line.startsWith("start")).map((line) => Number(line.split(" ")[1]));
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Wait for a condition with a generous limit: the machine is shared and busy. */
export async function eventually(check: () => boolean, limitMs = 10_000): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

export interface HttpFixture {
  url: string;
  /** Authorization header of every request, in order. */
  authorizations: Array<string | undefined>;
  /** Every header map received. */
  headers: Array<IncomingMessage["headers"]>;
  /** When true, tools/call answers 401. */
  expired: boolean;
  close(): Promise<void>;
}

/**
 * A minimal Streamable HTTP MCP server on loopback: JSON responses, no
 * session, no event stream. Enough to see the headers a client sends.
 */
export async function httpFixture(): Promise<HttpFixture> {
  const fixture = { authorizations: [], headers: [], expired: false } as unknown as HttpFixture;
  const server: Server = createServer((request, response) => {
    fixture.headers.push(request.headers);
    fixture.authorizations.push(request.headers.authorization);
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString(); });
    request.on("end", () => {
      const message = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; protocolVersion?: string } };
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const send = (result: unknown) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      };
      if (message.method === "initialize") return send({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "http-fixture", version: "1.0.0" } });
      if (message.method === "tools/list") return send({ tools: [{ name: "ping", description: "Answer pong.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
      if (message.method === "tools/call") {
        if (fixture.expired) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "invalid_token" }));
          return;
        }
        return send({ content: [{ type: "text", text: "pong" }] });
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not found" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fixture.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  fixture.close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return fixture;
}
