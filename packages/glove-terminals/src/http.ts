// Serving the links of terminals.
//
// One function from a web request to a web response, for any server that
// speaks those. It answers for the page, the terminal as data, what people
// do, the event stream and files, all below the terminal's own address.

import { readActRequest } from "./act";
import { createTerminalPage, type TerminalPage, type TerminalPreview } from "./page";
import { previewText } from "./present";
import { OBJECT_TYPE, type StoredTerminal, type TerminalAccess, type TerminalReader } from "./terminal";
import { UnknownTerminalError, type TerminalBackend } from "./terminals";
import { newToken } from "./tokens";
import { Limit } from "./web/limit";
import { asksForObject, fileIn, placeOf, readBody, type Place } from "./web/request";
import { isOver, terminalStream } from "./web/stream";

export type { TerminalPage, TerminalPageView, TerminalPreview } from "./page";

/** Who somebody is, and what they may see and do. */
export interface TerminalAccessDecision {
  /** `full`, `reduced` (look and not answer), `sign_in`, or `none`: as if the terminal weren't there. */
  readonly access: TerminalAccess;
  /** Who it is, when the application knows. Without `outside: false` they count as an outsider. */
  readonly by?: { readonly id?: string; readonly name?: string; readonly outside?: boolean };
  readonly signInUrl?: string;
  /** Buttons that need signing in first, as `tab/button`, or `*` for every button that answers or has an action. */
  readonly signInFor?: ReadonlyArray<string>;
  /** Why a button can't be used now, by `tab/button`. */
  readonly unavailable?: Readonly<Record<string, string>>;
}

export interface TerminalHandlerOptions {
  /**
   * What `mountTerminals` or `createTerminals` returned. With many agents, a
   * function that gives the ones of the agent a link belongs to. `agentOf`
   * tells which that is.
   */
  readonly terminals: TerminalBackend | ((token: string) => TerminalBackend | undefined | Promise<TerminalBackend | undefined>);
  /** Who is asking, and what they get. Asked for every request. */
  readonly access: (asked: { readonly request: Request; readonly terminal: StoredTerminal }) => TerminalAccessDecision | Promise<TerminalAccessDecision>;
  /** Draws the web page. The page of this package when left out. */
  readonly page?: TerminalPage;
  /** The `https` address of a picture for the preview chat apps show. Anybody with the link may see it. */
  readonly previewImage?: (terminal: StoredTerminal) => string | undefined | Promise<string | undefined>;
  /** Other web sites of the application whose pages draw terminals themselves, such as `https://app.example.com`. */
  readonly origins?: ReadonlyArray<string>;
  /** Web sites that may show the page in a frame. None when left out. */
  readonly frames?: ReadonlyArray<string>;
  /** Requests one link takes in a minute, in this process: 600 that look and 120 that do something when left out. */
  readonly perMinute?: { readonly looks?: number; readonly acts?: number };
  /** The largest file taken, in bytes. 20 MB when left out. */
  readonly maxFileBytes?: number;
  /** Told of requests that failed here. Printed when left out. */
  readonly failed?: (error: unknown, request: Request) => void;
}

/** The most that what somebody did can hold. Files are sent apart. */
const ACTS_BYTES = 1024 * 1024;
const FILE_BYTES = 20 * 1024 * 1024;
/** Files a browser may show in place, because none of them can run anything. */
const SHOWN_IN_PLACE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain)$/;

const PRIVATE = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

interface Found {
  readonly terminals: TerminalBackend;
  readonly terminal: StoredTerminal;
  readonly url: string;
}

export function createTerminalHandler(options: TerminalHandlerOptions): (request: Request) => Promise<Response> {
  const handler = new Handler(options);
  return (request) => handler.handle(request);
}

class Handler {
  private readonly page: TerminalPage;
  private readonly looks: Limit;
  private readonly acts: Limit;

  constructor(private readonly options: TerminalHandlerOptions) {
    this.page = options.page ?? createTerminalPage();
    this.looks = new Limit(options.perMinute?.looks ?? 600);
    this.acts = new Limit(options.perMinute?.acts ?? 120);
  }

  async handle(request: Request): Promise<Response> {
    let response: Response;
    try {
      response = await this.answer(request);
    } catch (error) {
      if (error instanceof UnknownTerminalError) response = await this.nothing(request);
      else {
        this.failed(error, request);
        response = problem(500, "Something went wrong here. Try again.");
      }
    }
    for (const [name, value] of Object.entries({ ...PRIVATE, ...this.sharing(request) })) response.headers.set(name, value);
    response.headers.append("vary", "accept, origin");
    return request.method === "HEAD" ? new Response(null, response) : response;
  }

  private async answer(request: Request): Promise<Response> {
    const place = placeOf(new URL(request.url));
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    const reads = request.method === "GET" || request.method === "HEAD";
    const does = place?.part === "acts" || place?.part === "files";
    if (!place) return this.nothing(request);
    if (does ? request.method !== "POST" : !reads) return problem(405, "This address doesn't take that.", { allow: does ? "POST" : "GET, HEAD" });

    const found = await this.find(place.token);
    if (!found) return this.nothing(request);
    const wait = (does ? this.acts : this.looks).take(found.terminal.id);
    if (wait) return problem(429, "That was a lot at once. Try again in a moment.", { "retry-after": String(wait) });
    // A page of another site can send a request in the name of whoever is signed in here.
    if (does && !this.isOwnPage(request, found.url)) return problem(403, "This has to come from the terminal's own page.");

    const reader = await this.reader(request, found.terminal);
    if (reader.access === "none") return this.nothing(request);
    switch (place.part) {
      case "terminal": return this.show(request, found, reader);
      case "stream": return this.stream(request, found, reader);
      case "acts": return this.act(request, found, reader);
      case "files": return this.keep(request, found, reader);
      case "file": return this.file(place, found, reader);
    }
  }

  private async find(token: string): Promise<Found | undefined> {
    const { terminals: given } = this.options;
    const terminals = typeof given === "function" ? await given(token) : given;
    const found = await terminals?.find(token);
    return terminals && found && { terminals, ...found };
  }

  // ─── Looking ───────────────────────────────────────────────────────────────

  private async show(request: Request, { terminals, terminal, url }: Found, reader: TerminalReader): Promise<Response> {
    const asked = asksForObject(request.headers.get("accept"));
    if (asked) return data(await terminals.read(terminal.id, { ...reader, card: asked.card }), reader.access === "sign_in" ? 401 : 200, OBJECT_TYPE);
    const object = await terminals.read(terminal.id, { ...reader, card: true });
    // Nobody should miss the page because of its preview.
    const preview = await this.preview(request, terminal, url, reader).catch((error: unknown) => { this.failed(error, request); return undefined; });
    // Chat apps read no preview from a page that comes with an error, so one that asks for signing in is an ordinary page.
    return this.html({ terminal: object, ...(preview ? { preview } : {}) });
  }

  /** What a chat app shows of the link: only what this address gives somebody it doesn't know. */
  private async preview(request: Request, terminal: StoredTerminal, url: string, reader: TerminalReader): Promise<TerminalPreview | undefined> {
    const known = request.headers.has("cookie") || request.headers.has("authorization");
    const { access } = known ? await this.reader(new Request(request.url, { headers: { accept: "text/html" } }), terminal) : reader;
    if (access === "none") return undefined;
    const title = previewText(terminal, terminal.document.title);
    if (access === "sign_in") return { title, url };
    const [description, image] = [previewText(terminal, terminal.document.prompt ?? ""), await this.options.previewImage?.(terminal)];
    return { title, url, ...(description ? { description } : {}), ...(image ? { image } : {}) };
  }

  private async nothing(request: Request): Promise<Response> {
    // The same reply for a terminal that isn't there and for one this person may not know of.
    if (asksForObject(request.headers.get("accept")) || (request.method !== "GET" && request.method !== "HEAD")) return problem(404, "There is no terminal here.");
    return this.html({}, 404);
  }

  private async html(view: Omit<Parameters<TerminalPage>[0], "nonce">, status = 200): Promise<Response> {
    const { frames = [] } = this.options;
    const nonce = newToken();
    const policy = [
      "default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`, "style-src-attr 'unsafe-inline'",
      "img-src 'self' https:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", `frame-ancestors ${frames.length ? frames.join(" ") : "'none'"}`,
    ].join("; ");
    return new Response(await this.page({ ...view, nonce }), {
      status,
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy, ...(frames.length ? {} : { "x-frame-options": "DENY" }) },
    });
  }

  private stream(request: Request, { terminals, terminal }: Found, reader: TerminalReader): Response {
    if (reader.access === "sign_in") return signIn(reader);
    const last = request.headers.get("last-event-id");
    const seen = last === null || !/^\d+$/.test(last) ? undefined : Number(last);
    // A browser stops connecting again when it is told that there is nothing.
    if (isOver(terminal) && seen !== undefined && seen >= terminal.revision) return new Response(null, { status: 204 });
    const headers = { "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no" };
    if (request.method === "HEAD") return new Response(null, { headers });
    const stream = terminalStream(terminal, {
      terminals,
      read: () => terminals.read(terminal.id, reader),
      ...(seen === undefined ? {} : { seen }),
      signal: request.signal,
      failed: (error) => { this.failed(error, request); },
    });
    return new Response(stream, { headers });
  }

  private async file({ file }: Place, { terminals, terminal }: Found, reader: TerminalReader): Promise<Response> {
    if (reader.access === "sign_in") return signIn(reader);
    const stored = await terminals.readFile(terminal.id, file!);
    if (!stored) return problem(404, "There is no file here.");
    const type = stored.type.toLowerCase().split(";", 1)[0]!.trim();
    const inPlace = SHOWN_IN_PLACE.test(type);
    return new Response(stored.bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": inPlace ? (type === "text/plain" ? "text/plain; charset=utf-8" : type) : "application/octet-stream",
        "content-disposition": `${inPlace ? "inline" : "attachment"}${stored.name ? `; filename*=UTF-8''${encodeURIComponent(stored.name).replace(/['()*]/g, (one) => `%${one.charCodeAt(0).toString(16)}`)}` : ""}`,
        // Somebody else made this file, and it comes from the application's own site.
        "content-security-policy": `default-src 'none'${type === "application/pdf" ? "" : "; sandbox"}`,
      },
    });
  }

  // ─── Doing ─────────────────────────────────────────────────────────────────

  private async act(request: Request, { terminals, terminal }: Found, reader: TerminalReader): Promise<Response> {
    // Another site's form can't send this type.
    if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) return problem(415, "Send this as application/json.");
    const body = await readBody(request, ACTS_BYTES);
    if (!body) return problem(413, "This is more than can be sent at once.");
    const asked = readActRequest(json(body));
    if (!asked) return problem(400, "This isn't something a person can do on a terminal.");
    const reply = await terminals.act(terminal.id, asked, reader);
    return data(reply, reply.outcome === "sign_in" ? 401 : 200);
  }

  private async keep(request: Request, { terminals, terminal }: Found, reader: TerminalReader): Promise<Response> {
    if (reader.access === "sign_in") return signIn(reader);
    const body = await readBody(request, this.options.maxFileBytes ?? FILE_BYTES);
    if (!body) return problem(413, "This file is too large.");
    const file = await fileIn(request.headers, body);
    if (!file) return problem(400, "There is no file in this.");
    const kept = await terminals.keepFile(terminal.id, file, reader);
    return "file" in kept ? data(kept) : problem(400, kept.problem);
  }

  // ─── Who it is, and where they come from ───────────────────────────────────

  private async reader(request: Request, terminal: StoredTerminal): Promise<TerminalReader> {
    const { access, by, signInUrl, signInFor, unavailable } = await this.options.access({ request, terminal });
    return {
      access,
      ...(by ? { by } : {}), ...(signInUrl ? { sign_in_url: signInUrl } : {}), ...(signInFor ? { sign_in_for: signInFor } : {}), ...(unavailable ? { unavailable } : {}),
    };
  }

  /** Whether it was sent by the terminal's page, by another page of the application or by something that isn't a browser. */
  private isOwnPage(request: Request, url: string): boolean {
    const origin = request.headers.get("origin");
    if (origin !== null) return origin === new URL(url).origin || origin === new URL(request.url).origin || this.isKnown(origin);
    const site = request.headers.get("sec-fetch-site");
    return site === null || site === "same-origin" || site === "none";
  }

  private isKnown(origin: string): boolean {
    return this.options.origins?.some((one) => URL.canParse(one) && new URL(one).origin === origin) ?? false;
  }

  /** Lets the application's other sites read the replies. */
  private sharing(request: Request): Record<string, string> {
    const origin = request.headers.get("origin");
    if (origin === null || !this.isKnown(origin)) return {};
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      ...(request.method === "OPTIONS" ? { "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "accept, content-type, content-disposition, last-event-id, authorization", "access-control-max-age": "600" } : {}),
    };
  }

  private failed(error: unknown, request: Request): void {
    if (this.options.failed) this.options.failed(error, request);
    else console.error("A request for a terminal failed:", error);
  }
}

function data(value: unknown, status = 200, type = "application/json"): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": type } });
}

function problem(status: number, error: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", ...headers } });
}

const signIn = (reader: TerminalReader): Response =>
  data({ error: "Sign in first.", ...(reader.sign_in_url ? { sign_in_url: reader.sign_in_url } : {}) }, 401);

function json(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}
