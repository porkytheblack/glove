import { join } from "node:path";
import { SqliteAdapter } from "station-adapter-sqlite";
import { defineApplication, type FoundryApplication } from "../../../src/application.js";
import { FileFoundryDataAdapter } from "../../../src/file-data.js";
import type { FoundryDataAdapter } from "../../../src/primitives.js";

/** An application whose runs are in a file, as its data is. */
export function queueApplication(directory: string, data: FoundryDataAdapter = new FileFoundryDataAdapter({ file: join(directory, "foundry.json") })): FoundryApplication {
  return defineApplication({
    name: "Run queue",
    data,
    runQueue: () => new SqliteAdapter({ dbPath: join(directory, process.env.FOUNDRY_TEST_QUEUE_FILE ?? "runs.sqlite") }),
  });
}

export default queueApplication(process.env.FOUNDRY_TEST_QUEUE_DIR!);
