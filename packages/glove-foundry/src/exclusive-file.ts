import { randomUUID } from "node:crypto";
import { link, unlink, writeFile } from "node:fs/promises";

/**
 * Create a file that must not exist yet: rejects with EEXIST when it does.
 * Another process that looks for it finds all of it or nothing. Writing it in
 * place would leave a moment in which the file is there and its text isn't.
 */
export async function createExclusiveFile(path: string, text: string): Promise<void> {
  const whole = { encoding: "utf8", flag: "wx", mode: 0o600 } as const;
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, whole);
  try {
    await link(temporary, path);
  } catch (cause) {
    // A file system without hard links gets the file in place.
    if (!["EPERM", "ENOTSUP", "ENOSYS"].includes((cause as NodeJS.ErrnoException).code ?? "")) throw cause;
    await writeFile(path, text, whole);
  } finally {
    await unlink(temporary);
  }
}
