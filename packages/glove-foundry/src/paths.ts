import { createHash } from "node:crypto";

/** What to call the file or folder of something with this id. It says whose it is, and is no other's, also where case doesn't count. */
export function fileNameOf(id: string): string {
  const said = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return `${said}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}
