// A browser sends what a page asks it to, also to this computer, and with
// whatever the person is signed in with here. So any site somebody looks at
// could use the API in their name, unless the server asks whose page it was.

import type { IncomingMessage } from "node:http";
import { isLoopbackHost } from "./loopback.js";

/** These change nothing, and a browser keeps the reply from a page of another site. */
const LOOKS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Whether a page of another site sent this, to do something here. */
export function isFromAnotherSite({ method = "GET", headers }: Pick<IncomingMessage, "method" | "headers">): boolean {
  if (LOOKS.has(method)) return false;
  const site = headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  // An older browser says only where the page is from. What isn't a browser says neither.
  const { origin, host } = headers;
  return origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== host);
}

/**
 * Whether a request was meant for this server. Somebody else can have a name
 * of theirs lead to this computer, and to the browser their page is then a
 * page of this server.
 */
export function isMeantFor(names: ReadonlyArray<string>, { headers: { host = "" } }: Pick<IncomingMessage, "headers">): boolean {
  const name = host.replace(/:\d*$/, "").toLowerCase();
  return isLoopbackHost(name) || names.some((one) => one.toLowerCase() === name);
}
