/**
 * `/api/terminals`: terminals for an application in a process of its own,
 * which has them as `client.terminals` and serves their links with that. Only
 * the application may call this API, so who a person is comes with the call.
 * It has found that out already.
 */
import { isUnknownTerminal, readActRequest, type StoredFile, type TerminalReader, type TerminalStatus } from "glove-terminals";
import { MAX_BODY_BYTES, RequestError, eventStream, json, readBytes, readJson, type ApiCall } from "./http-io.js";
import type { FoundryTerminals } from "./terminals.js";

/** As large as the link handler lets a file be, unless the server says otherwise. */
const FILE_BYTES = 20 * 1024 * 1024;
/** What somebody did, which a link takes a megabyte of, and who they are. */
const ACTS_BYTES = MAX_BODY_BYTES + 64 * 1024;

const PLACE = /^\/api\/terminals(?:\/([^/]+)(?:\/(read|acts|stream|files|close|withdraw)(?:\/([^/]+))?)?)?$/;

/** Answers a request for terminals. False when it isn't one. */
export async function serveTerminals(terminalsOf: () => FoundryTerminals, call: ApiCall, fileBytes = FILE_BYTES): Promise<boolean> {
  const { request, response, url, method } = call;
  const place = PLACE.exec(url.pathname);
  if (!place) return false;
  const terminals = terminalsOf();
  const [id = "", part, file] = place.slice(1).map((piece) => piece && decodeURIComponent(piece));
  switch (`${method} ${part ?? (id ? "one" : "all")}${file === undefined ? "" : " file"}`) {
    case "GET all": {
      const { agentId, conversationId, status } = Object.fromEntries(url.searchParams);
      json(response, 200, await terminals.list({ ...(agentId ? { agentId } : {}), ...(conversationId ? { conversationId } : {}), ...(status ? { status: status as TerminalStatus } : {}) }));
      return true;
    }
    case "GET one":
      json(response, 200, found(await terminals.get(id)));
      return true;
    // The secret half of a link comes in the body, so that no log of addresses has it.
    case "POST one": {
      if (id !== "find") return false;
      const { token } = await readJson(request) as { readonly token?: unknown };
      if (typeof token !== "string") throw new RequestError(400, "token is required.");
      json(response, 200, found((await terminals.find(token))?.terminal));
      return true;
    }
    case "POST read": {
      const { reader } = await readJson(request) as { readonly reader?: unknown };
      json(response, 200, await known(terminals.read(id, readerFrom(reader))));
      return true;
    }
    case "POST acts": {
      const { reader, ...body } = await readJson(request, ACTS_BYTES) as { readonly reader?: unknown };
      const asked = readActRequest(body);
      if (!asked) throw new RequestError(400, "key, revision and acts are required.");
      json(response, 200, await known(terminals.act(id, asked, readerFrom(reader))));
      return true;
    }
    case "GET stream": {
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isInteger(after)) throw new RequestError(400, "after must be a revision.");
      found(await terminals.get(id));
      eventStream(call, (write) => terminals.watch({ id, revision: after }, (terminal) => {
        write(`event: terminal\nid: ${terminal.revision}\ndata: ${JSON.stringify(terminal)}\n\n`);
      }));
      return true;
    }
    case "POST files": {
      const reader = readerFrom(fromHeader(call, "x-terminal-reader"));
      const { name, type = "application/octet-stream" } = (fromHeader(call, "x-terminal-file") ?? {}) as Partial<Pick<StoredFile, "name" | "type">>;
      const bytes = await readBytes(request, fileBytes);
      json(response, 200, await known(terminals.keepFile(id, { ...(name === undefined ? {} : { name: String(name) }), type: String(type), bytes }, reader)));
      return true;
    }
    case "GET files file": {
      const kept = await known(terminals.readFile(id, file!));
      if (!kept) throw new RequestError(404, "There is no such file.");
      const { bytes, ...about } = kept;
      // Somebody else made this file. Nothing here shows it, and no browser that gets it opens it.
      response.writeHead(200, {
        "content-type": "application/octet-stream", "content-disposition": "attachment", "cache-control": "no-store", "x-content-type-options": "nosniff",
        "x-terminal-file": encodeURIComponent(JSON.stringify(about)),
      });
      response.end(bytes);
      return true;
    }
    case "POST close":
      json(response, 200, { closed: await terminals.close(id) });
      return true;
    case "POST withdraw":
      json(response, 200, { withdrawn: await terminals.withdraw(id) });
      return true;
    default:
      return false;
  }
}

function found<T>(value: T | undefined): T {
  if (value === undefined) throw new RequestError(404, "Foundry terminal was not found.");
  return value;
}

/** What was asked of a terminal, when there is one. */
async function known<T>(asked: Promise<T>): Promise<T> {
  try {
    return await asked;
  } catch (error) {
    throw isUnknownTerminal(error) ? new RequestError(404, "Foundry terminal was not found.") : error;
  }
}

function readerFrom(value: unknown): TerminalReader {
  const reader = value as Partial<TerminalReader> | null | undefined;
  if (typeof reader?.access !== "string") throw new RequestError(400, "reader is required, with the access that person has.");
  return reader as TerminalReader;
}

/** Data in a header, for a request whose body is a file. */
function fromHeader({ request }: ApiCall, name: string): unknown {
  const value = request.headers[name];
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(decodeURIComponent(value)) as unknown;
  } catch {
    throw new RequestError(400, `${name} must be encoded JSON.`);
  }
}
