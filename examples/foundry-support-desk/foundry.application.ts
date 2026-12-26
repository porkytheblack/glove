import { FileFoundryDataAdapter, FileRecordOwnerStore, defineApplication } from "glove-foundry";
import { MemoryToolCallLedger } from "glove-core";
import { dataPath } from "./lib/paths.js";

export default defineApplication({
  name: "support-desk",
  data: new FileFoundryDataAdapter({ file: dataPath("foundry.json") }),
  // Which tickets belong to which instance: the owner hands a customer's
  // tickets to that customer's child, and the redact rules read it.
  recordOwners: new FileRecordOwnerStore({ file: dataPath("record-owners.json") }),
  // One row per tool call: who acted, for whom, what it touched, what was refused.
  ledger: new MemoryToolCallLedger(),
  // A run waits briefly for a decision, then suspends until the owner decides.
  approvals: { waitMs: 300 },
});
