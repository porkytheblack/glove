import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ToolCallLedger, ToolCallLedgerEntry, ToolCallLedgerQuery } from "glove-core";

/**
 * A tool call ledger of your own: one JSON line per write, appended to a
 * file, never rewritten. Glove writes a row when a call settles; should the
 * same call (`uid`) be written again, reading keeps its last line.
 *
 * Nothing in Glove reads this back to decide anything. It is for the people
 * who audit what agents did, so an append-only file you can ship to your log
 * store is the whole point. Swap the file for your database in production.
 */
export class JsonlToolCallLedger implements ToolCallLedger {
  /** Appends are chained so lines never interleave, whatever the order calls settle in. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  record(entry: ToolCallLedgerEntry): Promise<void> {
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      await appendFile(this.file, `${JSON.stringify(entry)}\n`);
    });
    return this.writing;
  }

  /** Newest first, one row per call, filtered like the built-in ledger. */
  async list(query: ToolCallLedgerQuery = {}): Promise<ReadonlyArray<ToolCallLedgerEntry>> {
    await this.writing;
    const latest = new Map<string, ToolCallLedgerEntry>();
    for (const line of await this.lines()) {
      const entry = JSON.parse(line) as ToolCallLedgerEntry;
      latest.delete(entry.uid); // re-inserted, so the map keeps the order of each call's last write
      latest.set(entry.uid, entry);
    }
    const rows = [...latest.values()]
      .filter((entry) => !query.uid || entry.uid === query.uid)
      .filter((entry) => !query.instanceId || entry.actor?.instanceId === query.instanceId)
      .reverse();
    return query.limit !== undefined ? rows.slice(0, query.limit) : rows;
  }

  /** Every line ever written, in order. */
  async lines(): Promise<string[]> {
    try {
      return (await readFile(this.file, "utf8")).split("\n").filter(Boolean);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
  }
}
