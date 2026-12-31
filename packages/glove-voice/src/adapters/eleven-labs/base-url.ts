/** Where ElevenLabs is, unless a data-residency host or a proxy is given. */
export const ELEVENLABS_API = "https://api.elevenlabs.io";

/** The HTTP address of an API path. */
export function apiUrl(baseUrl: string | undefined, path: string): string {
  return `${(baseUrl ?? ELEVENLABS_API).replace(/\/+$/, "")}${path}`;
}

/** The WebSocket address of an API path: the same host, over ws(s). */
export function socketUrl(baseUrl: string | undefined, path: string): string {
  return apiUrl(baseUrl, path).replace(/^http/, "ws");
}
