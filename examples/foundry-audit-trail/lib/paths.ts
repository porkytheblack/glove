import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Everything this example keeps: Foundry's data, record owners, the ledger, the expenses. */
export const dataDir = () => process.env.AUDIT_DATA_DIR ?? fileURLToPath(new URL("../.data/", import.meta.url));
export const dataPath = (...parts: string[]) => join(dataDir(), ...parts);
