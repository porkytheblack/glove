import { FileFoundryDataAdapter, FileRecordOwnerStore, defineApplication } from "glove-foundry";
import { JsonlToolCallLedger } from "./jsonl-ledger.js";
import { dataPath } from "./paths.js";

/**
 * Everything the application keeps is on disk, so a restart loses nothing:
 * instances and their grants, who filed each expense, and every tool call.
 * A function, so a restart can build it again from the files alone.
 */
export function createApplication() {
  return defineApplication({
    name: "audit-trail",
    data: new FileFoundryDataAdapter({ file: dataPath("foundry.json") }),
    // Who filed each expense, claimed from the records a call reports as created.
    recordOwners: new FileRecordOwnerStore({ file: dataPath("record-owners.json") }),
    // Your own ledger: any object with record() and, to read it back, list().
    ledger: new JsonlToolCallLedger(dataPath("ledger.jsonl")),
    approvals: { waitMs: 300 },
  });
}
