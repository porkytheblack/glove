// A host of its own, for the tests that need two: it opens the shared store,
// starts an executor on the shared folder, makes one call and reports what it
// was told. The test ends it.

import { join } from "node:path";
import { startExecutor } from "../../src/executor.js";
import { FileVaultStore } from "../../src/file.js";
import { createVault, type VaultCallReply } from "../../src/index.js";
import { callOn, OWNER } from "./world.js";

export interface HostTask {
  readonly folder: string;
  readonly uid: string;
  readonly site: string;
  readonly item: string;
  /** What the call is made with besides. */
  readonly waitMs?: number;
  readonly context?: unknown;
}

export type HostSays = { readonly executor: number } | { readonly reply: VaultCallReply };

process.on("message", async ({ folder, uid, site, item, waitMs, context }: HostTask) => {
  const executor = await startExecutor({ folder: join(folder, "executor"), testing: true, keyService: true, http: { privateOrigins: [site] } });
  const vault = createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "vault")), executor, testing: true });
  process.send!({ executor: executor.pid! } satisfies HostSays);
  const reply = await callOn(vault, "glove_http_request", { url: site, headers: { "x-key": { $vault: item } } }, { uid, context }, waitMs === undefined ? {} : { waitMs });
  process.send!({ reply } satisfies HostSays);
});
