import { fileURLToPath } from "node:url";
import { FoundryRuntime, FoundryServer, createFoundryClient } from "glove-foundry";
import config from "../foundry.config.js";
import { createApplication } from "../lib/application.js";

/**
 * Start the runtime and its HTTP server from what is on disk. Everything
 * after this goes through `client`, as an app outside the process would.
 */
export async function boot() {
  const application = createApplication();
  const runtime = await FoundryRuntime.discover({
    rootDir: fileURLToPath(new URL("../", import.meta.url)),
    agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
    application,
    config,
  });
  await runtime.start();
  const server = new FoundryServer(runtime, config.server);
  const { url } = await server.listen();
  const client = createFoundryClient({ baseUrl: url });
  return {
    url,
    application,
    client,
    async stop() {
      await server.close();
      await runtime.stop();
    },
  };
}
