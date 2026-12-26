// Who created each external record, kept by the controller for every agent.
//
// Glove claims the records a call reports as created for the acting
// instance. In Foundry each run is a separate process, so the store lives in
// the controller (the application's `recordOwners`, scoped by workspace) and
// runs reach it through core commands.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  MemoryRecordOwnerStore,
  recordKey,
  type RecordClaim,
  type RecordOwnerStore,
  type RecordRef,
  type RecordStamp,
} from "glove-core";

/** Asks the controller to claim records, or to say who created them. */
export type FoundryRecordsCommand =
  | {
      readonly type: "records";
      readonly id: string;
      readonly agentId: string;
      readonly workspaceId: string;
      readonly op: "claim";
      readonly claims: ReadonlyArray<RecordClaim>;
    }
  | {
      readonly type: "records";
      readonly id: string;
      readonly agentId: string;
      readonly workspaceId: string;
      readonly op: "owners";
      readonly refs: ReadonlyArray<RecordRef>;
    };

/**
 * A record owner store in one JSON file: for development and small
 * deployments. The first claim on a record wins. Bring your own store over
 * your database for production.
 */
export class FileRecordOwnerStore implements RecordOwnerStore {
  private loaded?: Promise<Map<string, RecordStamp>>;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly options: { readonly file: string }) {}

  private load(): Promise<Map<string, RecordStamp>> {
    this.loaded ??= readFile(this.options.file, "utf8")
      .then((text) => new Map(Object.entries(JSON.parse(text) as Record<string, RecordStamp>)))
      .catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return new Map<string, RecordStamp>();
        throw cause;
      });
    return this.loaded;
  }

  async claim(claims: ReadonlyArray<RecordClaim>, scope?: string): Promise<void> {
    const owned = await this.load();
    let changed = false;
    for (const claim of claims) {
      const key = recordKey(claim, scope);
      if (owned.has(key)) continue;
      owned.set(key, claim.stamp);
      changed = true;
    }
    if (!changed) return;
    const snapshot = JSON.stringify(Object.fromEntries(owned));
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.options.file), { recursive: true });
      const temporary = `${this.options.file}.${process.pid}.tmp`;
      await writeFile(temporary, snapshot);
      await rename(temporary, this.options.file);
    });
    await this.writing;
  }

  async owners(refs: ReadonlyArray<RecordRef>, scope?: string): Promise<ReadonlyArray<RecordStamp | undefined>> {
    const owned = await this.load();
    return refs.map((ref) => owned.get(recordKey(ref, scope)));
  }
}

/**
 * A run's view of the controller's store: every claim and lookup is a core
 * command, scoped to the run's workspace by the controller.
 */
export function commandRecordOwners(send: (command: { readonly op: "claim"; readonly claims: ReadonlyArray<RecordClaim> } | { readonly op: "owners"; readonly refs: ReadonlyArray<RecordRef> }) => Promise<unknown>): RecordOwnerStore {
  return {
    async claim(claims) {
      await send({ op: "claim", claims });
    },
    async owners(refs) {
      if (!refs.length) return [];
      const output = await send({ op: "owners", refs }) as { readonly stamps?: ReadonlyArray<RecordStamp | null> } | undefined;
      return refs.map((_, index) => output?.stamps?.[index] ?? undefined);
    },
  };
}

export { MemoryRecordOwnerStore };
