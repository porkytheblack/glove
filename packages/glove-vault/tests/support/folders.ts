import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/** A new folder that only this user can open, deleted when the test ends. */
export async function temporaryFolder(t: Pick<TestContext, "after">): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "glove-vault-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}
