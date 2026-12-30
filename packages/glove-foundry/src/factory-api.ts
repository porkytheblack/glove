/** `/api/factories`: the factories that there are, and adding and removing them while Foundry runs. */
import { z } from "zod";
import { FactoryError } from "./factories/problems.js";
import { MAX_BYTES } from "./factories/added.js";
import { RequestError, json, readJson, type ApiCall } from "./http-io.js";
import { isMeantFor } from "./other-sites.js";
import type { FoundryRuntime } from "./runtime.js";

const PLACE = /^\/api\/factories(?:\/([^/]+))?$/;

const upload = z.strictObject({
  files: z.record(z.string(), z.string()),
  env: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

/** Answers a request for factories. False when it isn't one. What is wrong with a factory comes back with 422, all of it at once. */
export async function serveFactories(runtime: FoundryRuntime, hosts: ReadonlyArray<string> = [], { request, response, url, method }: ApiCall): Promise<boolean> {
  const place = PLACE.exec(url.pathname);
  if (!place) return false;
  const name = place[1] === undefined ? undefined : decodeURIComponent(place[1]);
  if (name === undefined) {
    if (method !== "GET") return false;
    json(response, 200, { factories: runtime.factories(), registries: await runtime.registries(), adds: runtime.addsFactories });
    return true;
  }
  if (method !== "PUT" && method !== "DELETE") return false;
  // It changes what runs here. Without an authorization of the application, being on this computer is all that says who may,
  // and a page whose name was made to lead here would be on it too.
  if (!runtime.application.requestAuthorization && !isMeantFor(hosts, request)) {
    throw new RequestError(421, "Factories are added and removed by the name of this computer, such as 127.0.0.1, unless defineApplication has a requestAuthorization.");
  }
  if (method === "DELETE") {
    if (!runtime.factories().some((one) => one.name === name)) throw new RequestError(404, `Foundry factory "${name}" was not found.`);
    await runtime.removeFactory(name);
    json(response, 200, { removed: true });
    return true;
  }
  // The texts are in JSON, which takes more room than they do.
  const body = upload.safeParse(await readJson(request, 3 * MAX_BYTES));
  if (!body.success) throw new RequestError(400, `A factory is { files: { "factory.yaml": "…" }, env?: { NAME: "…" } }. ${body.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join(" ")}`);
  try {
    const sent = { name, ...body.data };
    json(response, 200, await (url.searchParams.get("check") === "true" ? runtime.checkFactory(sent) : runtime.addFactory(sent)));
  } catch (error) {
    if (!(error instanceof FactoryError)) throw error;
    json(response, 422, { error: error.message, file: error.filePath, problems: error.problems });
  }
  return true;
}
