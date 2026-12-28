// How a server is reached: at an address, or as a program on this computer.

import type { Readable } from "node:stream";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** Makes a request to a server at an address, as the global `fetch` does. */
export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export type ConnectMcpTransport =
  | { readonly kind: "http"; readonly url: string }
  | {
      readonly kind: "stdio";
      readonly command: string;
      readonly args?: ReadonlyArray<string>;
      readonly cwd?: string;
      readonly environment?: Readonly<Record<string, string>>;
      /**
       * Gets what the program writes to stderr, as it comes. Programs keep their
       * log there, and say there why they can't start. It can hold anything, so
       * it isn't for a model.
       */
      readonly stderr?: (text: string) => void;
    };

export type McpTransport = StreamableHTTPClientTransport | StdioClientTransport;

interface AtAnAddress {
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: McpFetch;
}

export function transportFor(target: ConnectMcpTransport, { headers, fetch }: AtAnAddress): McpTransport {
  if (target.kind === "http") {
    return new StreamableHTTPClientTransport(new URL(target.url), {
      ...(headers ? { requestInit: { headers } } : {}),
      ...(fetch ? { fetch } : {}),
    });
  }
  const { command, args, cwd, environment, stderr } = target;
  const program = new StdioClientTransport({
    command,
    ...(args ? { args: [...args] } : {}),
    ...(cwd ? { cwd } : {}),
    ...(environment ? { env: { ...getDefaultEnvironment(), ...environment } } : {}),
    stderr: "pipe",
  });
  // It is read even when nobody wants it. Otherwise a program with a long log
  // stands still as soon as the pipe is full.
  (program.stderr as Readable).setEncoding("utf8").on("data", (text: string) => stderr?.(text));
  return program;
}

const MOST_WAIT_MS = 2_000;

/**
 * Tells a server that nobody needs the session any more, which it keeps
 * otherwise. This never fails, and it doesn't wait long: some servers don't
 * offer it, and some don't answer.
 */
export async function endSession(transport: McpTransport): Promise<void> {
  if (!(transport instanceof StreamableHTTPClientTransport) || transport.sessionId === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const longEnough = new Promise<void>((resolve) => { timer = setTimeout(resolve, MOST_WAIT_MS); });
  await Promise.race([transport.terminateSession().catch(() => undefined), longEnough]);
  clearTimeout(timer);
}
