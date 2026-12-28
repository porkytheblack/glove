// Which sites an item may be used on. A site is an origin: scheme, host and
// port. An item saved for a host works on that host and the names under it,
// and never on a name above it or beside it.

import { VaultError } from "./errors.js";

export interface SiteRules {
  /** Accept `http://localhost` and `https://localhost`, on any port. For testing only. */
  readonly testing?: boolean;
  /**
   * True for a host under which strangers can have names of their own, such as
   * `co.uk` or `github.io`. The built-in answer is a short list and a rule for
   * country endings, which is not complete. An application that has the public
   * suffix list should answer from it here; its answer replaces the built-in one.
   */
  readonly isSharedSuffix?: (host: string) => boolean;
}

/** The origin a URL goes to, or undefined when it has none that could ever match a site. */
export function originOf(url: string): string | undefined {
  const parsed = parse(url);
  return parsed && (parsed.protocol === "https:" || parsed.protocol === "http:") ? parsed.origin : undefined;
}

/**
 * The origin to store for a site somebody typed or suggested. Throws
 * `bad_site`, with the reason, for one that would cover more than it says.
 */
export function siteToSave(site: string, rules: SiteRules = {}): string {
  const url = parse(site);
  if (!url) throw badSite("A site is written as an address, such as https://airline.example.");
  if (url.username || url.password) throw badSite("A site can't have a name or a password in its address.");
  const host = url.hostname;
  if (host === "localhost") {
    if (rules.testing) return url.origin;
    throw badSite("localhost works only in testing.");
  }
  if (url.protocol !== "https:") throw badSite("Only https sites can be saved.");
  if (isAddress(host)) {
    // One address can serve many sites on the usual port, so there it names
    // nobody in particular. A port of its own points at one service.
    if (!url.port) throw badSite("A bare network address needs a port of its own, such as https://192.0.2.7:8443.");
    return url.origin;
  }
  if (!host.includes(".")) throw badSite("A site needs a full name with a dot in it.");
  if (!/^(?!-)[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/.test(host)) throw badSite("That is not the full name of a site.");
  if ((rules.isSharedSuffix ?? isKnownSharedSuffix)(host)) {
    throw badSite("Anybody can have a site under that name. Use the full name of the one you mean.");
  }
  return url.origin;
}

/** Whether an item saved for `saved` may be used on `actual`. Both are origins. */
export function siteMatches(saved: string, actual: string, rules: Pick<SiteRules, "testing"> = {}): boolean {
  const from = parse(saved);
  const to = parse(actual);
  if (!from || !to || from.protocol !== to.protocol || from.port !== to.port) return false;
  if (from.hostname === "localhost") return rules.testing === true && to.hostname === "localhost";
  if (from.protocol !== "https:") return false;
  if (to.hostname === from.hostname) return true;
  // An address has no names under it, and a shared ending has only strangers under it.
  if (isAddress(from.hostname) || !from.hostname.includes(".") || isKnownSharedSuffix(from.hostname)) return false;
  return to.hostname.endsWith(`.${from.hostname}`);
}

function parse(text: string): URL | undefined {
  // The URL parser drops tabs and line breaks and trims spaces. An address that needs that is not one a person typed.
  if (typeof text !== "string" || /[\s\u0000-\u001f\\]/.test(text)) return undefined;
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

/** The URL parser has already turned every spelling of an IPv4 address into four numbers, and put IPv6 in brackets. */
function isAddress(host: string): boolean {
  return host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host);
}

function badSite(message: string): VaultError {
  return new VaultError("bad_site", message);
}

// ─── Shared endings ───────────────────────────────────────────────────────────

/** Second levels that a country's registry sells names under, such as `co` in `co.uk`. */
const COUNTRY_SECOND_LEVELS = new Set([
  "ac", "co", "com", "edu", "go", "gob", "gov", "govt", "gv", "ltd", "mil", "ne", "net", "nom", "or", "org", "plc", "sch", "school",
]);

/** Hosting services that give anybody a name under their own. `*` stands for any one label. */
const HOSTING = [
  "a.run.app", "appspot.com", "azurestaticapps.net", "azurewebsites.net", "bitbucket.io", "blob.core.windows.net", "blogspot.com",
  "cloudapp.azure.com", "cloudapp.net", "cloudfront.net", "cloudfunctions.net", "co.com", "deno.dev", "eu.com", "execute-api.*.amazonaws.com",
  "*.elb.amazonaws.com", "firebaseapp.com", "fly.dev", "github.io", "githubusercontent.com", "gitlab.io", "glitch.me", "herokuapp.com",
  "loca.lt", "myshopify.com", "netlify.app", "ngrok-free.app", "ngrok.app", "ngrok.io", "ondigitalocean.app", "onrender.com", "pages.dev",
  "r2.dev", "repl.co", "replit.app", "run.app", "s3.amazonaws.com", "s3.*.amazonaws.com", "storage.googleapis.com", "supabase.co", "surge.sh",
  "trycloudflare.com", "tumblr.com", "uk.com", "up.railway.app", "us.com", "vercel.app", "web.app", "weebly.com", "wixsite.com",
  "wordpress.com", "workers.dev",
].map((entry) => entry.split("."));

/**
 * The built-in answer to "can anybody have a name under this host?". It knows
 * country endings such as `co.uk` and a few dozen hosting services. It does
 * not know them all, and the README says so.
 */
export function isKnownSharedSuffix(host: string): boolean {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2) return true;
  if (labels.length === 2 && labels[1]!.length === 2 && COUNTRY_SECOND_LEVELS.has(labels[0]!)) return true;
  return HOSTING.some((entry) => entry.length === labels.length && entry.every((label, at) => label === "*" || label === labels[at]));
}
