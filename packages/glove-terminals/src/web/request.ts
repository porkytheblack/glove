// Reading what a request asks for.

import type { StoredFile } from "../host";
import { OBJECT_TYPE } from "../terminal";

/** What of a terminal a request is for. */
export interface Place {
  readonly token: string;
  readonly part: "terminal" | "acts" | "stream" | "files" | "file";
  readonly file?: string;
}

/** A link ends in the token of its terminal. What clients send and follow is below it. */
export function placeOf(url: URL): Place | undefined {
  let steps: string[];
  try {
    steps = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  const [before, parent, last] = [steps.at(-3), steps.at(-2), steps.at(-1)];
  if (last === undefined) return undefined;
  if (parent === "files" && before !== undefined) return { token: before, part: "file", file: last };
  if (last === "acts" || last === "stream" || last === "files") return parent === undefined ? undefined : { token: parent, part: last };
  return { token: last, part: "terminal" };
}

/** Whether somebody asks for the terminal as data, and then whether they draw only cards. Undefined for a web page. */
export function asksForObject(accept: string | null): { readonly card: boolean } | undefined {
  const weight = (parameters: ReadonlyArray<string>) => Number(parameters.find((one) => one.startsWith("q="))?.slice(2) ?? 1);
  let [object, page, card] = [0, 0, false];
  for (const range of (accept ?? "").toLowerCase().split(",")) {
    const [type, ...parameters] = range.split(";").map((part) => part.trim().replace(/\s*=\s*/, "="));
    if (type === OBJECT_TYPE) {
      object = weight(parameters);
      card = parameters.some((one) => one === "present=card" || one === 'present="card"');
    } else if (type === "text/html") page = weight(parameters);
  }
  return object > 0 && object >= page ? { card } : undefined;
}

/** A body of at most this many bytes. Undefined when it is larger. */
export async function readBody(request: Request, most: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > most) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

/** The file in a request: a form with one, or the file itself with its name in `Content-Disposition`. */
export async function fileIn(headers: Headers, body: Uint8Array<ArrayBuffer>): Promise<StoredFile | undefined> {
  const type = headers.get("content-type") ?? "application/octet-stream";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    const name = nameIn(headers.get("content-disposition"));
    return body.length ? { ...(name ? { name } : {}), type, bytes: body } : undefined;
  }
  const form = await new Response(body, { headers: { "content-type": type } }).formData().catch(() => undefined);
  if (!form) return undefined;
  for (const value of form.values()) {
    if (typeof value === "string") continue;
    return { ...(value.name ? { name: baseName(value.name) } : {}), type: value.type || "application/octet-stream", bytes: new Uint8Array(await value.arrayBuffer()) };
  }
  return undefined;
}

function nameIn(disposition: string | null): string | undefined {
  const encoded = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition ?? "");
  try {
    if (encoded) return baseName(decodeURIComponent(encoded.trim()));
  } catch {
    // It isn't encoded the way it says. The plain name does as well.
  }
  const name = plain?.[1] ?? plain?.[2]?.trim();
  return name ? baseName(name) : undefined;
}

/** A name without the folders some clients send with it, and without anything that isn't text. */
const baseName = (name: string): string => name.replace(/^.*[/\\]/, "").replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200);
