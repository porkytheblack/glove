// The unguessable part of a link, and the id that is made from it.

const TOKEN_BYTES = 18;

/** 144 random bits, as text that fits into an address. */
export function newToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

/** The id of the terminal with this token. The token can't be worked out from it, so an id can be shown and written down. */
export async function idOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return `trm_${base64url(new Uint8Array(digest)).slice(0, 12)}`;
}

/** Whether two tokens are the same, in a time that says nothing about where they differ. */
export function sameToken(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let differing = 0;
  for (let index = 0; index < a.length; index++) differing |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return differing === 0;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
