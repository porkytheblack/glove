/**
 * A model request whose transport failed is sent again.
 *
 * A request that dies on the wire (a stream cut part way, a reset connection, a gateway's 502)
 * has changed nothing: no tool ran and nothing was stored, so sending it again is safe, and the
 * alternative is a turn of many requests lost to one bad connection. What the model itself
 * refused (a 400, a 401, a context that is too long) is not retried, and neither is a request the
 * caller aborted.
 */
import type { ModelAdapter, NotifySubscribersFunction } from "glove-core";

/** How long to wait before each further attempt. Its length is the default number of retries. */
export const MODEL_RETRY_WAITS_MS: readonly number[] = [1000, 4000, 15000];

const CODES: ReadonlySet<string> = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ERR_STREAM_PREMATURE_CLOSE",
]);

/** Statuses that say "not now" rather than "not this request". */
const STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);

/** What fetch and the HTTP clients say when a connection or a stream died under them. */
const WORDS = /\b(terminated|fetch failed|socket hang up|premature close|other side closed|connection error|connection reset|connection closed|network error|request timed out)\b/i;

const ABORTS: ReadonlySet<string> = new Set(["AbortError", "APIUserAbortError"]);

/**
 * Why a failed model request is worth sending again, or undefined when it is not. Looks down the
 * chain of causes: fetch wraps the socket's error, and SDKs wrap fetch's.
 */
export function transientFailure(cause: unknown): string | undefined {
  let verdict: string | undefined;
  let at: unknown = cause;
  for (let depth = 0; depth < 6 && at !== null && typeof at === "object"; depth++) {
    const error = at as { name?: unknown; code?: unknown; status?: unknown; message?: unknown; cause?: unknown };
    if (typeof error.name === "string" && ABORTS.has(error.name)) return undefined;
    const status = typeof error.status === "number" ? error.status : typeof error.code === "number" ? error.code : undefined;
    // A status is the server's own answer: one that is not transient settles it, whatever the message says.
    if (status !== undefined && status >= 400) return STATUSES.has(status) ? `HTTP ${status}` : undefined;
    if (verdict === undefined) {
      if (typeof error.code === "string" && CODES.has(error.code)) verdict = error.code;
      else if (typeof error.message === "string" && WORDS.test(error.message)) verdict = error.message.slice(0, 120);
    }
    at = error.cause;
  }
  return verdict;
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export interface RetryOptions {
  /** Waits before each further attempt; an empty list turns retrying off. */
  waitsMs: readonly number[];
  /** Told before each further attempt, with which one it is (1 for the first retry) and why. */
  onRetry?: (attempt: number, reason: string) => void;
}

/**
 * `adapter`, with a request whose transport failed sent again after a wait. The adapter's own
 * name and system prompt are used as they are. Text a failed attempt had already streamed has
 * been delivered and is delivered again by the attempt that succeeds; its tool calls are not.
 */
export function retrying(adapter: ModelAdapter, options: RetryOptions): ModelAdapter {
  if (!options.waitsMs.length) return adapter;
  // An adapter can be shared between threads and holds one system prompt at a time, read before
  // its first await: a later attempt gives it this request's prompt again in the same step.
  let system: string | undefined;
  return {
    get name() { return adapter.name; },
    setSystemPrompt: (systemPrompt) => { system = systemPrompt; adapter.setSystemPrompt(systemPrompt); },
    prompt: async (request, notify, signal) => {
      // This request's prompt, taken before the first wait: by a later attempt another request
      // through the same wrapper may have set its own.
      const own = system;
      for (let attempt = 0; ; attempt++) {
        // A tool call announced by an attempt that then fails would stay requested for ever on
        // whatever listens. From the first one on, the attempt's events wait for it to succeed.
        const held: Array<() => Promise<void>> = [];
        const guarded: NotifySubscribersFunction = async (name, data) => {
          if (name === "tool_use" || held.length) held.push(() => notify(name, data));
          else await notify(name, data);
        };
        try {
          if (attempt > 0 && own !== undefined) adapter.setSystemPrompt(own);
          const result = await adapter.prompt(request, guarded, signal);
          for (const send of held) await send();
          return result;
        } catch (cause) {
          const reason = signal?.aborted ? undefined : transientFailure(cause);
          const waitMs = options.waitsMs[attempt];
          if (reason === undefined || waitMs === undefined) throw cause;
          options.onRetry?.(attempt + 1, reason);
          await wait(waitMs, signal);
          if (signal?.aborted) throw cause;
        }
      }
    },
  };
}
