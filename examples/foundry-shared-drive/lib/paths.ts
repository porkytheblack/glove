import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Everything this example keeps: Foundry's data, transcripts, the drive, who made what. */
export const dataDir = () => process.env.DRIVE_DATA_DIR ?? fileURLToPath(new URL("../.data/", import.meta.url));
export const dataPath = (...parts: string[]) => join(dataDir(), ...parts);
