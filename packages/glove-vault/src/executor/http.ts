// `glove_http_request`, as the executor makes it. Values are kept as bytes
// until the server has been reached and its certificate checked, and only then
// put into the header or the body.

import { request as startRequest, type IncomingMessage } from "node:http";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { concat, utf8, wipe, type Bytes } from "../bytes.js";
import { isPlainObject } from "../canonical.js";
import { VaultError } from "../errors.js";
import type { Reference } from "../references.js";
import type { Scrubber } from "../scrub.js";
import { NetworkProblem, openSocket, reasonFor, type Reach } from "./network.js";

export interface HttpLimits {
  /** For the whole request, redirects included. */
  readonly timeoutMs: number;
  /** How many characters of the response the agent gets. */
  readonly maxResponse: number;
}

export interface HttpContext {
  readonly reach: Reach;
  readonly limits: HttpLimits;
  readonly signal: AbortSignal;
  /** The bytes a reference stands for. They stay the caller's to overwrite. */
  readonly valueOf: (reference: Reference) => Uint8Array;
  readonly scrubber: Scrubber;
  /** The longest value in bytes, and 0 without one: how far past the limit to read, so that a value cut in half is still recognised. */
  readonly longestValue: number;
  /** Called when the first value is about to be written to the server. */
  readonly onHandedOver: () => void;
}

export interface HttpResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly truncated?: true;
  readonly note?: string;
}

const MOST_REDIRECTS = 5;
const SPARE = 1024 * 1024;
/** How many times the length of an answer to read, at most, before giving up on filling it. */
const MOST_LOOKED_AT = 8;

// ─── Reading the arguments ────────────────────────────────────────────────────

type Parts = ReadonlyArray<string | Reference>;
type Chunk = Bytes | { readonly reference: Reference; readonly as: "raw" | "json" | "form" };

export interface PreparedRequest {
  readonly method: string;
  readonly url: URL;
  readonly headers: ReadonlyArray<{ readonly name: string; readonly parts: Parts }>;
  readonly body: ReadonlyArray<Chunk> | undefined;
}

const holdsReference = (parts: Parts | ReadonlyArray<Chunk> | undefined) =>
  (parts ?? []).some((part) => typeof part === "object" && !(part instanceof Uint8Array));

/** What the connection decides for itself, or what would let one request hide another. */
const NOT_THE_AGENTS = /^(?:host|connection|content-length|transfer-encoding|upgrade|te|trailer|expect|keep-alive|accept-encoding|proxy-.*|sec-.*)$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** Ways to ask for a piece of an answer. Where a site shows the value, a few letters of it would come back, and those can't be recognised. */
const FOR_A_PIECE = /^(?:(?:if-|request-|x-ms-)?range|a-im)$/;

/** Check a request before anybody is asked about it. Throws `malformed`. */
export function prepareRequest(args: unknown): PreparedRequest {
  if (!isPlainObject(args)) throw malformed("The request must be an object.");
  const method = args.method === undefined ? "GET" : String(args.method).toUpperCase();
  if (!METHODS.has(method)) throw malformed(`The method must be one of ${[...METHODS].join(", ")}.`);
  const url = addressOf(args.url);
  if (!url) throw malformed('"url" must be a full web address, such as https://api.example.com/v1, without a name or a password in it.');

  const headers = readHeaders(args.headers);
  const contentType = headers.find((header) => header.name === "content-type")?.parts;
  if (contentType && !(contentType.length === 1 && typeof contentType[0] === "string")) throw malformed("The content type can't hold a reference.");
  if (args.body === undefined || args.body === null) {
    mustNotAskForPieces(headers);
    return { method, url, headers, body: undefined };
  }
  if (method === "GET" || method === "HEAD") throw malformed(`A ${method} request has no body.`);
  const { body, type } = readBody(args.body, contentType?.[0] as string | undefined);
  mustNotAskForPieces(headers, body);
  return { method, url, body, headers: contentType ? headers : [...headers, { name: "content-type", parts: [type] }] };
}

function mustNotAskForPieces(headers: PreparedRequest["headers"], body?: PreparedRequest["body"]): void {
  if (!holdsReference(body) && !headers.some((header) => holdsReference(header.parts))) return;
  const piece = headers.find((header) => FOR_A_PIECE.test(header.name));
  if (piece) throw malformed(`The header "${piece.name}" asks for a piece of the answer, and a request with a secret can't. Leave it out.`);
}

function addressOf(value: unknown): URL | undefined {
  if (typeof value !== "string" || /[\s\u0000-\u001f\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return undefined;
    url.hash = "";
    return url;
  } catch {
    return undefined;
  }
}

function readHeaders(value: unknown): PreparedRequest["headers"] {
  if (value === undefined || value === null) return [];
  if (!isPlainObject(value) || "$vault" in value || "$vaultText" in value) throw malformed('"headers" must be an object with one text for each header.');
  const seen = new Set<string>();
  return Object.entries(value).map(([given, content]) => {
    const name = given.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) throw malformed("A header has a name that isn't allowed.");
    if (NOT_THE_AGENTS.test(name)) throw malformed(`The header "${name}" is set by the request itself. Leave it out.`);
    if (seen.has(name)) throw malformed(`The header "${name}" is there twice.`);
    seen.add(name);
    const parts = partsOf(typeof content === "number" ? String(content) : content);
    if (!parts || parts.some((part) => typeof part === "string" && /[\u0000-\u0008\u000a-\u001f\u007f]/.test(part))) {
      throw malformed(`The header "${name}" must be a text of one line.`);
    }
    return { name, parts };
  });
}

/** A text, one reference or a text with references in it. Undefined for anything else. */
function partsOf(value: unknown): Parts | undefined {
  if (typeof value === "string") return [value];
  if (!isPlainObject(value)) return undefined;
  if (typeof value.$vault === "string") return [toReference(value)];
  if (Array.isArray(value.$vaultText)) return value.$vaultText.map((part: unknown) => typeof part === "string" ? part : toReference(part as Record<string, unknown>));
  return undefined;
}

function toReference(value: Record<string, unknown>): Reference {
  return { item: String(value.$vault), ...(typeof value.field === "string" ? { field: value.field } : {}) };
}

function readBody(value: unknown, contentType: string | undefined): { body: Chunk[]; type: string } {
  const parts = partsOf(value);
  if (parts) {
    const type = parts.length === 1 && typeof parts[0] === "string" && isJson(parts[0]) ? "application/json" : "text/plain;charset=utf-8";
    return { type, body: parts.map((part) => typeof part === "string" ? utf8(part) : { reference: part, as: "raw" }) };
  }
  if (!isPlainObject(value) && !Array.isArray(value)) throw malformed('"body" must be a text or an object.');
  if (contentType === undefined || /^[^;]*[/+]json\b/i.test(contentType)) {
    const body: Chunk[] = [];
    writeJson(value, body);
    return { type: "application/json", body };
  }
  if (/^application\/x-www-form-urlencoded\b/i.test(contentType)) return { type: contentType, body: writeForm(value) };
  throw malformed(`Give the body as a text for the content type ${contentType.slice(0, 80)}. An object is sent as JSON or as a form.`);
}

function isJson(text: string): boolean {
  try {
    return typeof JSON.parse(text) === "object";
  } catch {
    return false;
  }
}

/** JSON written piece by piece, so that a value is only ever copied as bytes. */
function writeJson(value: unknown, out: Chunk[]): void {
  const parts = isPlainObject(value) ? partsOf(value) : undefined;
  if (parts) {
    out.push(utf8('"'));
    for (const part of parts) out.push(typeof part === "string" ? utf8(JSON.stringify(part).slice(1, -1)) : { reference: part, as: "json" });
    out.push(utf8('"'));
  } else if (Array.isArray(value)) {
    value.forEach((entry, at) => {
      out.push(utf8(at ? "," : "["));
      writeJson(entry, out);
    });
    out.push(utf8(value.length ? "]" : "[]"));
  } else if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    entries.forEach(([name, entry], at) => {
      out.push(utf8(`${at ? "," : "{"}${JSON.stringify(name)}:`));
      writeJson(entry, out);
    });
    out.push(utf8(entries.length ? "}" : "{}"));
  } else {
    out.push(utf8(JSON.stringify(value) ?? "null"));
  }
}

function writeForm(value: unknown): Chunk[] {
  if (!isPlainObject(value)) throw malformed("A form is an object with one text for each field.");
  const out: Chunk[] = [];
  for (const [name, content] of Object.entries(value)) {
    for (const entry of Array.isArray(content) ? content as unknown[] : [content]) {
      const parts = partsOf(typeof entry === "number" || typeof entry === "boolean" ? String(entry) : entry);
      if (!parts) throw malformed(`The form field "${name}" must be a text.`);
      out.push(utf8(`${out.length ? "&" : ""}`), formBytes(utf8(name)), utf8("="));
      for (const part of parts) out.push(typeof part === "string" ? formBytes(utf8(part)) : { reference: part, as: "form" });
    }
  }
  return out;
}

const jsonByte = new Map([[0x22, '\\"'], [0x5c, "\\\\"], [0x08, "\\b"], [0x0c, "\\f"], [0x0a, "\\n"], [0x0d, "\\r"], [0x09, "\\t"]]);

function jsonBytes(value: Uint8Array): Bytes {
  return eachByte(value, (byte) => jsonByte.get(byte) ?? (byte < 0x20 ? `\\u${byte.toString(16).padStart(4, "0")}` : undefined));
}

function formBytes(value: Uint8Array): Bytes {
  return eachByte(value, (byte) => {
    if (byte === 0x20) return "+";
    return /[A-Za-z0-9*._-]/.test(String.fromCharCode(byte)) && byte < 0x80 ? undefined : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  });
}

function eachByte(value: Uint8Array, rewrite: (byte: number) => string | undefined): Bytes {
  // Six bytes is the longest that one byte becomes. The scratch copy is overwritten because it holds the value too.
  const scratch = new Uint8Array(value.length * 6);
  let at = 0;
  for (const byte of value) {
    const text = rewrite(byte);
    if (text === undefined) scratch[at++] = byte;
    else for (let index = 0; index < text.length; index++) scratch[at++] = text.charCodeAt(index);
  }
  const result = scratch.slice(0, at);
  wipe(scratch);
  return result;
}

// ─── Making the request ───────────────────────────────────────────────────────

/** Make the request and follow its redirects. Throws a `NetworkProblem` or a `VaultError`, with a message that repeats nothing. */
export async function sendRequest(prepared: PreparedRequest, context: HttpContext): Promise<HttpResult> {
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(context.limits.timeoutMs)]);
  let request = prepared;
  const notes: string[] = [];
  for (let redirects = 0; ; redirects++) {
    let response: Awaited<ReturnType<typeof exchange>>;
    try {
      response = await exchange(request, context, signal);
    } catch (error) {
      if (error instanceof VaultError) throw error;
      const reason = context.signal.aborted ? "The call was stopped." : signal.aborted ? "The server took too long." : reasonFor(error);
      throw new NetworkProblem(redirects ? `${reason} That was after the site had sent the request on to ${context.scrubber.text(request.url.origin)}.` : reason);
    }
    const next = response.location === undefined ? undefined : afterRedirect(request, response.status, response.location, context.scrubber);
    if (next?.note) notes.push(next.note);
    if (!next?.request) {
      const { location: _, ...result } = response;
      return { ...result, ...(notes.length ? { note: notes.join(" ") } : {}) };
    }
    if (redirects === MOST_REDIRECTS) throw new NetworkProblem("The site sent the request on too many times.");
    request = next.request;
  }
}

/**
 * The request that follows a redirect, or none when following it would be
 * wrong. A value goes only to the origin it was released for: on the way to
 * any other, what held it is left out, and it never comes back.
 */
function afterRedirect(from: PreparedRequest, status: number, location: string, scrubber: Scrubber): { request?: PreparedRequest; note?: string } {
  let target: URL | undefined;
  try {
    target = addressOf(new URL(location, from.url).href);
  } catch {
    target = undefined;
  }
  if (!target) return { note: "The site sent the request on to an address that can't be used, so it was not followed." };
  const shown = scrubber.text(target.origin);
  if (from.url.protocol === "https:" && target.protocol !== "https:") return { note: `The site sent the request on to ${shown}, which isn't secure, so it was not followed.` };

  // The way browsers do it: a 303 always becomes a GET, and a POST does after a 301 or a 302.
  const becomesGet = status === 303 ? from.method !== "HEAD" : (status === 301 || status === 302) && from.method === "POST";
  const plain: PreparedRequest = becomesGet
    ? { method: "GET", url: target, headers: from.headers.filter((header) => header.name !== "content-type"), body: undefined }
    : { ...from, url: target };
  if (target.origin === from.url.origin) return { request: plain };

  if (scrubber.has(target.href)) return { note: `The site put a secret into an address on ${shown} and sent the request on to it, so it was not followed.` };
  if (holdsReference(plain.body)) return { note: `The site sent the request on to ${shown}. It was not followed, because the secret in its body may only go to ${from.url.origin}.` };
  const headers = plain.headers.filter((header) => !holdsReference(header.parts) && !/^(?:authorization|cookie)$/.test(header.name));
  const left = headers.length < plain.headers.length;
  return {
    request: { ...plain, headers },
    note: `The site sent the request on to ${shown}. It was followed${left ? " without the secret" : ""}.`,
  };
}

async function exchange(prepared: PreparedRequest, context: HttpContext, signal: AbortSignal): Promise<HttpResult & { readonly location?: string }> {
  const { method, url } = prepared;
  const socket = await openSocket(url, context.reach, signal);
  let body: Bytes | undefined;
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const holds = holdsReference(prepared.body) || prepared.headers.some((header) => holdsReference(header.parts));
      body = prepared.body && fillBody(prepared.body, context.valueOf);
      const headers: Record<string, string | number> = {
        host: url.host, connection: "close", "accept-encoding": "gzip, deflate, br", "user-agent": "glove-vault", accept: "*/*",
        ...Object.fromEntries(prepared.headers.map(({ name, parts }) => [name, fillHeader(parts, context.valueOf)])),
        ...(body ? { "content-length": body.length } : {}),
      };
      // No `agent`, not even `false`: any agent opens a connection of its own, and that one's address was never checked.
      const outgoing = startRequest({ method, path: `${url.pathname}${url.search}`, headers, setHost: false, createConnection: () => socket, signal });
      outgoing.once("response", resolve);
      outgoing.once("error", reject);
      if (holds) context.onHandedOver();
      outgoing.end(body);
    });
    const headers = shownHeaders(response, context);
    const location = [301, 302, 303, 307, 308].includes(response.statusCode ?? 0) ? response.headers.location : undefined;
    const { body: content, swapped, ...rest } = await readContent(response, method, context);
    // These say how long or which bytes the body was before anything in it was swapped.
    if (swapped) for (const name of Object.keys(headers)) if (/digest|md5|etag/.test(name)) delete headers[name];
    return { status: response.statusCode ?? 0, headers, body: content, ...rest, ...(location === undefined ? {} : { location }) };
  } finally {
    socket.destroy();
    wipe(body);
  }
}

function fillBody(chunks: ReadonlyArray<Chunk>, valueOf: HttpContext["valueOf"]): Bytes {
  const filled = chunks.map((chunk) => {
    if (chunk instanceof Uint8Array) return { bytes: chunk, own: false };
    const value = valueOf(chunk.reference);
    if (chunk.as === "raw") return { bytes: value, own: false };
    return { bytes: chunk.as === "json" ? jsonBytes(value) : formBytes(value), own: true };
  });
  const body = concat(...filled.map((entry) => entry.bytes));
  wipe(...filled.map((entry) => entry.own ? entry.bytes : undefined));
  return body;
}

/** Node takes a header as text with one character for each byte, so this is where a value becomes a string. */
function fillHeader(parts: Parts, valueOf: HttpContext["valueOf"]): string {
  return parts.map((part) => {
    const bytes = typeof part === "string" ? utf8(part) : valueOf(part);
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    // Saying more would tell the agent something about the value.
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(text)) throw new VaultError("failed", "The request could not be made.");
    return text;
  }).join("");
}

// ─── Reading the response ─────────────────────────────────────────────────────

/** A session cookie is as good as a password. The others are about the connection. */
const NOT_SHOWN = /^(?:set-cookie2?|transfer-encoding|connection|keep-alive|content-encoding|date)$/;

function shownHeaders(response: IncomingMessage, { scrubber, longestValue }: HttpContext): Record<string, string> {
  const shown: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    if (value === undefined || NOT_SHOWN.test(name)) continue;
    // Where the site repeats a value, how long its answer is would give the value's length away.
    if (longestValue && /(?:^|-)length$/.test(name)) continue;
    shown[scrubber.text(name)] = scrubber.text(Array.isArray(value) ? value.join(", ") : value);
  }
  return shown;
}

interface Content {
  readonly body: unknown;
  /** Whether a value was taken out of it. */
  readonly swapped: boolean;
  readonly truncated?: true;
}

async function readContent(response: IncomingMessage, method: string, { limits: { maxResponse }, scrubber, longestValue }: HttpContext): Promise<Content> {
  if (method === "HEAD" || response.statusCode === 204 || response.statusCode === 304) return { body: "", swapped: false };
  const type = response.headers["content-type"] ?? "";
  // An encoding can make one byte of a value into many. So this much at the end of what was read may be the first part of one.
  const unsure = Math.min(SPARE, longestValue * 16 + 64);

  /** What the agent gets of the body as far as it was read. Undefined when that isn't enough to fill it. */
  const look = (chunks: ReadonlyArray<Uint8Array>, more: boolean): Content | undefined => {
    const read = toText(Buffer.concat(chunks), type, more);
    if (!read) return { body: `(The body is ${/^[\w.+/-]{1,80}/.exec(type)?.[0] ?? "not text"} and was left out.)`, swapped: false };
    const { text, charset } = read;
    const clean = (charset === "utf-8" ? scrubber : scrubber.readAs(charset)).text(text, more ? text.length - unsure : text.length, maxResponse + 1);
    // Cut after the swapping. Cut before it, the place where the answer ends would show how long a value is.
    const body = clean.slice(0, maxResponse);
    const swapped = body !== text.slice(0, body.length);
    if (clean.length > maxResponse) return { body, swapped, truncated: true };
    if (more) return undefined;
    return { body: /^[^;]*[/+]json\b/i.test(type) ? parsed(body) : body, swapped };
  };

  const chunks: Uint8Array[] = [];
  const first = maxResponse + unsure + 1;
  let length = 0;
  let enough = first;
  for await (const chunk of decoded(response) as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    length += chunk.length;
    if (length < enough) continue;
    const content = look(chunks, true);
    if (content) return content;
    // Letters outside English take up to four bytes. More than that means that long values became short labels.
    if (length >= first * MOST_LOOKED_AT) return { body: "(The body was left out, because most of it repeats a secret.)", swapped: true };
    enough = length * 2;
  }
  return look(chunks, false)!;
}

function decoded(response: IncomingMessage): Readable {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip()
    : encoding === "deflate" ? createInflate()
    : encoding === "br" ? createBrotliDecompress()
    : undefined;
  if (decoder) return pipeline(response, decoder, () => {});
  if (encoding && encoding !== "identity") throw new NetworkProblem("The server packed its answer in a way that can't be read here.");
  return response;
}

/**
 * The body as text and the character set it was read with. Undefined when it
 * isn't text: a value could hide in there where nothing would find it. With
 * `more`, the last letter may be cut in half, and is left out then.
 */
function toText(bytes: Uint8Array, type: string, more: boolean): { text: string; charset: string } | undefined {
  const [name = ""] = type.toLowerCase().split(";");
  const textual = /^(?:text\/|application\/(?:json|xml|javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|x-ndjson|problem\+json))|[+/](?:json|xml|text|yaml)$/.test(name.trim());
  if (!textual) {
    if (name.trim() && name.trim() !== "application/octet-stream") return undefined;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: more });
      return text.includes("\u0000") ? undefined : { text, charset: "utf-8" };
    } catch {
      return undefined;
    }
  }
  const decoder = decoderFor(/charset\s*=\s*"?([\w.:-]+)/i.exec(type)?.[1]);
  return { text: decoder.decode(bytes, { stream: more }), charset: decoder.encoding };
}

/** Reads what the server says it wrote, or UTF-8 when it says nothing or something nobody knows. */
function decoderFor(charset: string | undefined): TextDecoder {
  try {
    return new TextDecoder(charset);
  } catch {
    return new TextDecoder();
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function malformed(message: string): VaultError {
  return new VaultError("malformed", message);
}
