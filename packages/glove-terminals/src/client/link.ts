// Reading the data of a terminal from its link.
//
// It works as a link preview does. The address gives the data to whoever asks
// for it, and the head of a web page says where the data of a terminal is.

import { OBJECT_TYPE, type TerminalObject } from "../terminal";

const AS_CARD = `${OBJECT_TYPE}; present=card`;
/** The head of a page is within its first part. */
const HEAD_LENGTH = 256 * 1024;

export interface ReadTerminalOptions {
  /** Makes the requests. The platform's own when left out. */
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
}

export interface FoundTerminal {
  readonly terminal: TerminalObject;
  /** Where the data came from. */
  readonly address: string;
}

/**
 * The terminal behind a link, as the person who asks may see it. Undefined
 * when there is none, so any link can be tried. Throws when nobody can tell,
 * because the host didn't answer.
 */
export async function readTerminal(url: string, options: ReadTerminalOptions = {}): Promise<TerminalObject | undefined> {
  return (await findTerminal(url, options))?.terminal;
}

export async function findTerminal(url: string, options: ReadTerminalOptions = {}): Promise<FoundTerminal | undefined> {
  // A page has to do when the address knows no terminals.
  const first = await ask(url, `${AS_CARD}, text/html;q=0.5`, options);
  if (!first) return undefined;
  if (!isPage(first)) return terminalIn(first, url);
  const address = dataAddress(await first.text(), absolute(first.url || url));
  const second = address && await ask(address, AS_CARD, options);
  return second && !isPage(second) ? terminalIn(second, address) : undefined;
}

async function ask(url: string, accept: string, { fetch: own = fetch, signal }: ReadTerminalOptions): Promise<Response | undefined> {
  const response = await own(url, { headers: { accept }, credentials: "include", ...(signal ? { signal } : {}) });
  // One that asks for signing in still says what it is about.
  if (response.ok || response.status === 401) return response;
  if (response.status >= 500 || response.status === 429) throw new Error(`The host of this link answered with ${response.status}.`);
  return undefined;
}

const isPage = (response: Response): boolean => /^text\/html\b/i.test(response.headers.get("content-type") ?? "");

async function terminalIn(response: Response, asked: string): Promise<FoundTerminal | undefined> {
  const object = await response.json().catch(() => undefined) as Partial<TerminalObject> | null | undefined;
  if (typeof object?.version !== "number" || typeof object.document?.title !== "string" || !Array.isArray(object.answers) || !object.links) return undefined;
  const address = absolute(response.url || asked);
  return { terminal: withOwnLinks(object as TerminalObject, address), address };
}

/**
 * A terminal may only send this app back to where it came from. Otherwise the
 * author of some link could have requests made in the name of whoever opens it.
 */
export function withOwnLinks(terminal: TerminalObject, address: string): TerminalObject {
  const own = Object.entries(terminal.links).filter(([, link]) => typeof link === "string" && sameOrigin(link, address));
  return { ...terminal, links: Object.fromEntries(own) };
}

function sameOrigin(link: string, address: string): boolean {
  return URL.canParse(address) && URL.canParse(link, address) && new URL(link, address).origin === new URL(address).origin;
}

/** An address on the page this runs in, written out whole. */
export function absolute(url: string): string {
  const page = globalThis.location?.href;
  return page && URL.canParse(url, page) ? new URL(url, page).href : url;
}

/** An address that is safe to link to or load from: `https`, or `http` for a terminal that came over `http` itself. */
export function webAddress(text: string | undefined, base: string | undefined): URL | undefined {
  if (!text || !URL.canParse(text, base)) return undefined;
  const url = new URL(text, base);
  if (url.username || url.password) return undefined;
  return url.protocol === "https:" || (url.protocol === "http:" && base?.startsWith("http:")) ? url : undefined;
}

/** Where the head of a page says that the data of its terminal is. */
function dataAddress(page: string, base: string): string | undefined {
  const head = page.slice(0, HEAD_LENGTH).split(/<\/head\s*>/i, 1)[0]!;
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const { rel, type, href } = attributesOf(tag);
    if (type?.toLowerCase() !== OBJECT_TYPE || !rel?.toLowerCase().split(/\s+/).includes("alternate")) continue;
    const address = webAddress(href, base);
    if (address) return address.href;
  }
  return undefined;
}

function attributesOf(tag: string): Record<string, string | undefined> {
  return Object.fromEntries([...tag.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map(([, name, double, single, bare]) =>
    [name!.toLowerCase(), (double ?? single ?? bare ?? "").replaceAll("&amp;", "&")]));
}
