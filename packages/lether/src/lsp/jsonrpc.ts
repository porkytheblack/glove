/**
 * JSON-RPC 2.0 over a byte stream with `Content-Length` framing, as language
 * servers speak it on stdio.
 *
 * Written here rather than taken from `vscode-jsonrpc`: the client needs
 * framing, request ids, timeouts and cancellation, about 150 lines, and a
 * dependency would bring its own event and cancellation types that the pool
 * would only translate back into promises and AbortSignals.
 */
import type { Readable, Writable } from "node:stream";

export class RpcError extends Error {
  override readonly name = "RpcError";
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(message);
  }
}

export class RpcTimeoutError extends Error {
  override readonly name = "RpcTimeoutError";
}

export type RequestHandler = (params: unknown) => unknown;
export type NotificationHandler = (params: unknown) => void;

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  cleanup: () => void;
}

const HEADER_END = Buffer.from("\r\n\r\n");
/** A frame larger than this is a broken or hostile server, not a big answer. */
const MAX_FRAME = 64 * 1024 * 1024;

export class JsonRpcConnection {
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers = new Map<string, NotificationHandler>();
  private closedWith: Error | undefined;

  constructor(input: Readable, private readonly output: Writable) {
    input.on("data", (chunk: Buffer) => this.receive(chunk));
    output.on("error", () => undefined);
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler): void {
    this.notificationHandlers.set(method, handler);
  }

  /** Send a request. It rejects on timeout, abort, an error response, or the connection closing. */
  request<T = unknown>(method: string, params: unknown, options: { timeoutMs: number; signal?: AbortSignal }): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    if (options.signal?.aborted) return Promise.reject(abortError());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const cancel = (reason: Error) => {
        if (!this.pending.has(id)) return;
        this.pending.get(id)!.cleanup();
        this.pending.delete(id);
        this.notify("$/cancelRequest", { id });
        reject(reason);
      };
      const timer = setTimeout(() => cancel(new RpcTimeoutError(`no answer to ${method} within ${options.timeoutMs} ms`)), options.timeoutMs);
      const onAbort = () => cancel(abortError());
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanup: () => { clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort); },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closedWith) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** Fail every pending request; later requests fail at once. */
  close(reason: Error): void {
    if (this.closedWith) return;
    this.closedWith = reason;
    for (const [id, entry] of this.pending) {
      entry.cleanup();
      this.pending.delete(id);
      entry.reject(reason);
    }
  }

  private send(message: unknown): void {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    try {
      this.output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
    } catch {
      // The process is gone; its exit handler closes the connection.
    }
  }

  private receive(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      const end = this.buffer.indexOf(HEADER_END);
      if (end < 0) return;
      const header = this.buffer.subarray(0, end).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        // Not a frame header: skip to after it rather than stall forever.
        this.buffer = this.buffer.subarray(end + HEADER_END.length);
        continue;
      }
      const length = Number(match[1]);
      if (length > MAX_FRAME) {
        this.close(new RpcError(`the server sent a ${length}-byte message`));
        this.buffer = Buffer.alloc(0);
        return;
      }
      const start = end + HEADER_END.length;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString("utf8");
      this.buffer = this.buffer.subarray(start + length);
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(body) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.dispatch(message);
    }
  }

  private dispatch(message: Record<string, unknown>): void {
    const { id, method } = message;
    if (typeof method === "string") {
      if (id === undefined || id === null) {
        try { this.notificationHandlers.get(method)?.(message.params); } catch { /* a handler's bug must not kill the stream */ }
        return;
      }
      const handler = this.requestHandlers.get(method);
      if (!handler) {
        this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unhandled method ${method}` } });
        return;
      }
      Promise.resolve()
        .then(() => handler(message.params))
        .then(
          (result) => this.send({ jsonrpc: "2.0", id, result: result ?? null }),
          (cause: unknown) => this.send({ jsonrpc: "2.0", id, error: { code: -32603, message: cause instanceof Error ? cause.message : String(cause) } }),
        );
      return;
    }
    if (typeof id !== "number") return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.cleanup();
    const error = message.error as { message?: string; code?: number; data?: unknown } | undefined;
    if (error) entry.reject(new RpcError(`${entry.method} failed: ${error.message ?? "unknown error"}`, error.code, error.data));
    else entry.resolve(message.result);
  }
}

export function abortError(): Error {
  const error = new Error("The request was cancelled.");
  error.name = "AbortError";
  return error;
}
