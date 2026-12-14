/**
 * A typed client for letherd. `connect({ home })` reads `daemon.json`;
 * `new LetherdClient({ url, token })` takes them directly.
 *
 * `events(id)` is an async iterator of decoded Lether events that survives a
 * dropped connection: it reconnects with `after=<last seq>`, so a client sees
 * every event once, or a `dropped` marker for those the daemon no longer holds.
 */
import { homedir } from "node:os";
import { decodeEvent, type LetherEvent } from "lether";
import { readDaemonFile } from "./daemon-file.js";
import type { SessionInfo, TurnOutcome } from "./sessions.js";

export type { SessionInfo, TurnOutcome } from "./sessions.js";

export interface CreateSessionRequest {
  root: string;
  model?: string;
  mode?: "plan" | "default" | "accept-edits" | "auto";
  trust?: "stored" | "trusted" | "untrusted";
  resume?: string;
  label?: string;
  /** The most model calls one turn may make (1-1000). */
  maxTurns?: number;
}

/** A pending approval or question as the API shows it (no raw call descriptor). */
export type PendingView =
  | { kind: "approval"; id: string; thread: string; tool: string; callKind: string; description: string; command?: string; paths: string[]; input: string; reason: string; rule?: string; alwaysAllow: string[]; alwaysAllowNote?: string; createdAt: string; expiresAt?: string }
  | { kind: "question"; id: string; thread: string; question: string; options: string[]; createdAt: string; expiresAt?: string };

export type InteractionAnswer = { decision: "allow" | "allow-always" | "deny"; note?: string } | { answer?: string };

export class LetherdError extends Error {
  override readonly name = "LetherdError";
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface LetherdClientOptions {
  url: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}

export interface EventsOptions {
  /** Start after this seq. Default 0: everything the daemon still holds. */
  after?: number;
  signal?: AbortSignal;
  /** Reconnect attempts in a row before giving up. Default 10. */
  maxReconnects?: number;
  /** First reconnect delay; doubles up to 5 s. Default 100 ms. */
  backoffMs?: number;
}

export class LetherdClient {
  private readonly fetcher: typeof globalThis.fetch;
  readonly url: string;

  constructor(private readonly options: LetherdClientOptions) {
    this.url = options.url.replace(/\/$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.fetcher(`${this.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.options.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let parsed: unknown;
    try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = undefined; }
    if (!response.ok) {
      const message = (parsed as { error?: unknown } | undefined)?.error;
      throw new LetherdError(response.status, typeof message === "string" ? message : `letherd answered ${response.status}.`);
    }
    return parsed as T;
  }

  health(): Promise<{ ok: boolean; version: string; startedAt: string }> {
    return this.request("GET", "/health");
  }

  createSession(input: CreateSessionRequest): Promise<SessionInfo> {
    return this.request("POST", "/sessions", input);
  }

  async listSessions(filter: { label?: string } = {}): Promise<SessionInfo[]> {
    const query = filter.label ? `?label=${encodeURIComponent(filter.label)}` : "";
    return (await this.request<{ sessions: SessionInfo[] }>("GET", `/sessions${query}`)).sessions;
  }

  getSession(id: string): Promise<SessionInfo> {
    return this.request("GET", `/sessions/${encodeURIComponent(id)}`);
  }

  async closeSession(id: string): Promise<void> {
    await this.request("DELETE", `/sessions/${encodeURIComponent(id)}`);
  }

  /** Start a turn. 409 (`LetherdError`) while one runs, unless `queue`. */
  prompt(id: string, prompt: string, options: { queue?: boolean } = {}): Promise<{ turn: number; queued: boolean }> {
    return this.request("POST", `/sessions/${encodeURIComponent(id)}/prompt`, { prompt, ...(options.queue ? { queue: true } : {}) });
  }

  /** Start a turn and wait for its outcome in the same request. */
  run(id: string, prompt: string, options: { queue?: boolean; signal?: AbortSignal } = {}): Promise<TurnOutcome> {
    return this.request("POST", `/sessions/${encodeURIComponent(id)}/prompt`, { prompt, wait: true, ...(options.queue ? { queue: true } : {}) }, options.signal);
  }

  /** Wait for a turn's outcome. */
  turn(id: string, turn: number, options: { signal?: AbortSignal } = {}): Promise<TurnOutcome> {
    return this.request("GET", `/sessions/${encodeURIComponent(id)}/turns/${turn}?wait=1`, undefined, options.signal);
  }

  interrupt(id: string): Promise<{ interrupted: boolean; dropped: number }> {
    return this.request("POST", `/sessions/${encodeURIComponent(id)}/interrupt`, {});
  }

  async pending(id: string): Promise<PendingView[]> {
    return (await this.request<{ pending: PendingView[] }>("GET", `/sessions/${encodeURIComponent(id)}/pending`)).pending;
  }

  async respond(id: string, requestId: string, answer: InteractionAnswer): Promise<void> {
    await this.request("POST", `/sessions/${encodeURIComponent(id)}/interactions/${encodeURIComponent(requestId)}`, answer);
  }

  /** Withdraw one open request without an answer (it was not a person's refusal); the reason reaches the model. */
  async cancel(id: string, requestId: string, reason?: string): Promise<void> {
    await this.request("POST", `/sessions/${encodeURIComponent(id)}/interactions/${encodeURIComponent(requestId)}/cancel`, reason !== undefined ? { reason } : {});
  }

  /** Decoded events of a session, reconnecting with `after` until the session is disposed or `signal` aborts. */
  events(id: string, options: EventsOptions = {}): AsyncIterable<LetherEvent> {
    const client = this;
    return {
      async *[Symbol.asyncIterator]() {
        let after = options.after ?? 0;
        let failures = 0;
        const maxReconnects = options.maxReconnects ?? 10;
        let delay = options.backoffMs ?? 100;
        while (!options.signal?.aborted) {
          let response: Response;
          try {
            response = await client.fetcher(`${client.url}/sessions/${encodeURIComponent(id)}/events?after=${after}&format=ndjson`, {
              headers: { authorization: `Bearer ${client.options.token}` },
              ...(options.signal ? { signal: options.signal } : {}),
            });
          } catch (cause) {
            if (options.signal?.aborted) return;
            if (++failures > maxReconnects) throw cause;
            await new Promise((resolveWait) => setTimeout(resolveWait, delay));
            delay = Math.min(delay * 2, 5_000);
            continue;
          }
          if (!response.ok || !response.body) {
            const text = await response.text().catch(() => "");
            // The session is gone: nothing to reconnect to.
            if (response.status === 404) return;
            let message = `letherd answered ${response.status}.`;
            try { message = (JSON.parse(text) as { error?: string }).error ?? message; } catch { /* keep the status */ }
            throw new LetherdError(response.status, message);
          }
          failures = 0;
          delay = options.backoffMs ?? 100;
          const decoder = new TextDecoder();
          let buffer = "";
          let disposed = false;
          try {
            for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
              buffer += decoder.decode(chunk, { stream: true });
              let newline: number;
              while ((newline = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (!line.trim()) continue;
                const event = decodeEvent(line);
                if (event.seq > after || event.type === "dropped") after = Math.max(after, event.seq);
                yield event;
                if (event.type === "session.disposed") disposed = true;
              }
            }
          } catch (cause) {
            if (options.signal?.aborted) return;
            if (cause instanceof Error && cause.name === "EventDecodeError") throw cause;
            // A broken connection: reconnect from the last seq seen.
          }
          if (disposed) return;
          if (options.signal?.aborted) return;
          if (++failures > maxReconnects) throw new LetherdError(0, "The event stream kept closing; gave up reconnecting.");
          await new Promise((resolveWait) => setTimeout(resolveWait, delay));
          delay = Math.min(delay * 2, 5_000);
        }
      },
    };
  }
}

/** A client for the daemon that runs for `home` (default: the real home), from its `daemon.json`. */
export function connect(options: { home?: string; fetch?: typeof globalThis.fetch } = {}): LetherdClient {
  const info = readDaemonFile(options.home ?? homedir());
  if (!info) throw new LetherdError(0, "No letherd is running for this home (no valid ~/.lether/daemon.json).");
  const host = info.host.includes(":") ? `[${info.host}]` : info.host;
  return new LetherdClient({ url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${info.port}`, token: info.token, ...(options.fetch ? { fetch: options.fetch } : {}) });
}
