import { join } from "node:path";
import { Effect, Layer } from "effect";
import { defineApplication } from "../../../src/application.js";
import { FileFoundryDataAdapter } from "../../../src/file-data.js";
import { memoryAccountDirectory, memoryEventStore, memoryTopologyStore } from "../../../src/services.js";
import { route } from "./mail.js";

/** A database that doesn't close. */
const stuck = Layer.scopedDiscard(Effect.addFinalizer(() => Effect.promise(() => Promise.reject(new Error("refused to close")))));

export default defineApplication({
  name: "Uncaught",
  data: new FileFoundryDataAdapter({ file: join(process.env.FOUNDRY_TEST_DIR!, "foundry.json") }),
  routes: [route],
  ...(process.env.FOUNDRY_TEST_STUCK ? { services: Layer.mergeAll(memoryAccountDirectory([]), memoryTopologyStore, memoryEventStore, stuck) } : {}),
});
