/** What the parts of the client share. Nothing here needs Node. */

/** Send a request to the runtime, by its path. */
export type Send = (path: string, init?: RequestInit) => Promise<Response>;

export async function readResponse<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as { error?: string } & T;
  if (!response.ok) {
    throw new Error(payload.error ?? `Foundry request failed (${response.status}).`);
  }
  return payload;
}

/** What a reply holds, or nothing when there is no such thing. */
export async function readFound<T>(response: Response): Promise<T | undefined> {
  if (response.status !== 404) return readResponse<T>(response);
  await response.body?.cancel();
  return undefined;
}

export function posted(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}
