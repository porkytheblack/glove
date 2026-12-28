/** `client.caches`: the caches of every agent, over the routes in `cache-api.ts`. */
import type { FoundryCaches } from "./caches.js";
import { posted, readFound, readResponse, type Send } from "./client-io.js";

export function cachesOver(send: Send): FoundryCaches {
  const at = (...place: ReadonlyArray<string>) => `/api/caches/${place.map(encodeURIComponent).join("/")}`;
  return {
    list: async (agentId) => readResponse(await send(at(agentId))),
    definition: async (agentId, cache) => readFound(await send(at(agentId, cache))),
    define: async (agentId, definition) => readResponse(await send(at(agentId), posted(definition))),
    query: async (agentId, query) => readResponse(await send(at(agentId, query.cache, "query"), posted(query))),
    write: async (agentId, write) => readResponse(await send(at(agentId, write.cache, "write"), posted(write))),
    remove: async (agentId, cache) => {
      const { removed } = await readResponse<{ readonly removed: boolean }>(await send(at(agentId, cache), { method: "DELETE" }));
      return removed;
    },
  };
}
