import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Everything this example keeps: Foundry's data, transcripts, the calendar, the ledger. */
export const dataDir = () => process.env.CALENDAR_DATA_DIR ?? fileURLToPath(new URL("../.data/", import.meta.url));
export const dataPath = (...parts: string[]) => join(dataDir(), ...parts);
