import { FileFoundryDataAdapter, defineApplication } from "glove-foundry";
import { MemoryToolCallLedger } from "glove-core";
import { dataPath } from "./lib/paths.js";

export default defineApplication({
  name: "mesh-household",
  data: new FileFoundryDataAdapter({ file: dataPath("foundry.json") }),
  // One row per tool call: which instance acted, on whose message, in which thread.
  ledger: new MemoryToolCallLedger(),
});
