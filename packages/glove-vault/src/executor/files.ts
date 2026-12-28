// The executor's own folder: its long-term key, the keyholders it trusts and,
// with a key service, the owners' keys. Every file is readable by this
// operating-system user alone. Another program of the same user can read them
// too, which the README says.

import { createHash, randomUUID } from "node:crypto";
import { appendFile, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { VaultError } from "../errors.js";

export class PrivateFolder {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** The content of a file, or undefined when there is none. */
  async read<T>(name: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(join(this.path, name), "utf8")) as T;
    } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined;
      // The parser's message quotes the text it failed on, and that text may be a key.
      throw new VaultError("not_set_up", `The file ${name} in the executor's folder can't be read${codeOf(error) ? ` (${codeOf(error)})` : ""}.`);
    }
  }

  /** Replace a file in one step, so that a crash leaves the old one or the new one. */
  async write(name: string, value: unknown): Promise<void> {
    const temporary = join(this.path, `${name}.${randomUUID()}`);
    try {
      await this.create(temporary, value);
      await rename(temporary, join(this.path, name));
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  }

  /** Create a file unless it is there already. Returns what is in it afterwards, so two processes that start together agree. */
  async writeOnce<T>(name: string, value: T): Promise<T> {
    const target = join(this.path, name);
    try {
      await this.create(target, value);
      return value;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    // The other process may be between creating the file and filling it.
    for (let tries = 0; ; tries++) {
      try {
        return (await this.read<T>(name))!;
      } catch (error) {
        if (tries >= 20) throw error;
        await new Promise((done) => setTimeout(done, 25));
      }
    }
  }

  async append(name: string, line: unknown): Promise<void> {
    await appendFile(join(this.path, name), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }

  private async create(path: string, value: unknown): Promise<void> {
    const file = await open(path, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
  }
}

/** A file name for an owner. A digest, because an owner's id can hold anything. */
export function ownerFile(kind: "trust" | "keys", owner: string): string {
  return `${kind}-${createHash("sha256").update(owner).digest("hex").slice(0, 40)}.json`;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}
