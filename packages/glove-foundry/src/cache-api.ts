/** `/api/caches`: the caches of every agent, for an application in a process of its own. It has them as `client.caches`. */
import type { CacheQueryInput, CacheWrite } from "glove-caches";
import type { FoundryCaches } from "./caches.js";
import { RequestError, json, readJson, type ApiCall } from "./http-io.js";

const PLACE = /^\/api\/caches\/([^/]+)(?:\/([^/]+)(?:\/(query|write))?)?$/;

/** Answers a request for caches. False when it isn't one. What a cache refuses is an answer too, with `ok: false`. */
export async function serveCaches(cachesOf: () => FoundryCaches, { request, response, url, method }: ApiCall): Promise<boolean> {
  const place = PLACE.exec(url.pathname);
  if (!place) return false;
  const caches = cachesOf();
  const [agentId = "", cache, part] = place.slice(1).map((piece) => piece && decodeURIComponent(piece));
  const body = async (): Promise<Record<string, unknown>> => {
    const given = await readJson(request);
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new RequestError(400, "The request body must be an object.");
    return given as Record<string, unknown>;
  };
  if (cache === undefined) {
    if (method === "GET") json(response, 200, await caches.list(agentId));
    else if (method === "POST") json(response, 200, await caches.define(agentId, await body()));
    else return false;
    return true;
  }
  switch (`${method} ${part ?? ""}`) {
    case "GET ": {
      const definition = await caches.definition(agentId, cache);
      if (!definition) throw new RequestError(404, "Foundry cache was not found.");
      json(response, 200, definition);
      return true;
    }
    case "DELETE ":
      json(response, 200, { removed: await caches.remove(agentId, cache) });
      return true;
    // The address says which cache it is, whatever the body says.
    case "POST query":
      json(response, 200, await caches.query(agentId, { ...await body(), cache } as unknown as CacheQueryInput));
      return true;
    case "POST write":
      json(response, 200, await caches.write(agentId, { ...await body(), cache } as unknown as CacheWrite));
      return true;
    default:
      return false;
  }
}
