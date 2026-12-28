// Sending what a person does to the host.

import type { ActReply, ActRequest } from "../terminal";

/** How long one try may take, and how long to wait before the next. */
const TRY_MS = 20_000;
const FIRST_WAIT_MS = 600;
const LONGEST_WAIT_MS = 3_000;

/** `gone`: the terminal isn't there for this person any more. */
export type Undelivered = "gone" | "offline" | "busy";

/** Send a request until there is a reply. Its key makes sure that it counts once, however often it arrives. */
export async function deliver(address: string, request: ActRequest, send: typeof fetch): Promise<ActReply | Undelivered> {
  for (let wait = FIRST_WAIT_MS; ; wait *= 2) {
    const response = await within(TRY_MS, (signal) => send(address, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), credentials: "include", signal,
    }));
    const reply = response && (response.ok || response.status === 401) ? await response.json().catch(() => undefined) as ActReply | undefined : undefined;
    if (reply?.outcome) return reply;
    if (response && response.status >= 400 && response.status < 500 && response.status !== 429) return "gone";
    if (wait > LONGEST_WAIT_MS) return response?.status === 429 ? "busy" : "offline";
    await new Promise((resolve) => { setTimeout(resolve, wait); });
  }
}

/** Keep a file with the host. It gives the id that goes with the answer, or says what is wrong with the file. */
export async function sendFile(address: string, file: Blob & { readonly name?: string }, send: typeof fetch): Promise<{ readonly file?: string; readonly error?: string }> {
  const form = new FormData();
  form.append("file", file, file.name ?? "file");
  const response = await send(address, { method: "POST", body: form, credentials: "include" }).catch(() => undefined);
  return await response?.json().catch(() => undefined) as { file?: string; error?: string } | undefined ?? {};
}

async function within(ms: number, make: (signal: AbortSignal) => Promise<Response>): Promise<Response | undefined> {
  const limit = new AbortController();
  const timer = setTimeout(() => { limit.abort(); }, ms);
  try {
    return await make(limit.signal);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** A name for one request. Some platforms have no `crypto`, and it only has to be a different one each time. */
export function newKey(): string {
  const bytes = globalThis.crypto?.getRandomValues?.(new Uint8Array(16)) ?? Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
