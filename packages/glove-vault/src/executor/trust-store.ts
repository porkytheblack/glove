// The keyholders this executor believes, remembered across restarts. The
// vault sends its list along with every request, and only those vouched for by
// one that is believed already are added to it.

import { VaultError } from "../errors.js";
import type { TrustNotes } from "../messages.js";
import { extendTrust, type TrustedKeys } from "../trust.js";
import { ownerFile, type PrivateFolder } from "./files.js";

interface Remembered {
  readonly owner: string;
  readonly trusted: TrustedKeys;
  /** Never believed again, whoever vouches for them. */
  readonly removed: ReadonlyArray<string>;
}

export class TrustStore {
  private readonly folder: PrivateFolder;
  private readonly given: Readonly<Record<string, TrustedKeys>>;
  private queue: Promise<unknown> = Promise.resolve();

  /** `given` are the keyholders the application named at start, by owner. */
  constructor(folder: PrivateFolder, given: Readonly<Record<string, TrustedKeys>> = {}) {
    this.folder = folder;
    this.given = given;
  }

  /** The key to check a keyholder's signatures with. Throws `untrusted_keyholder` for one nobody trusted vouches for. */
  async keyOf(owner: string, keyholder: string, notes: TrustNotes): Promise<string> {
    const { trusted } = await this.update(owner, notes);
    const key = Object.hasOwn(trusted, keyholder) ? trusted[keyholder] : undefined;
    // The vault's own list has to have it as well, so a device removed there stops counting here at once.
    if (!key || !notes.keyholders.some((card) => card.id === keyholder)) {
      throw new VaultError("untrusted_keyholder", "No keyholder that is already trusted vouches for this one.");
    }
    return key;
  }

  update(owner: string, notes: TrustNotes): Promise<Remembered> {
    // One at a time: two changes that both start from the same file would lose one of them.
    const next = this.queue.then(() => this.change(owner, notes));
    this.queue = next.catch(() => {});
    return next;
  }

  private async change(owner: string, notes: TrustNotes): Promise<Remembered> {
    const name = ownerFile("trust", owner);
    const before = await this.folder.read<Remembered>(name);
    const given = Object.hasOwn(this.given, owner) ? this.given[owner] : undefined;
    const known = before || given ? { ...given, ...before?.trusted } : undefined;
    const removed = [...new Set([...(before?.removed ?? []), ...notes.removed])];
    const gone = new Set(removed);
    const kept = known && Object.fromEntries(Object.entries(known).filter(([id]) => !gone.has(id)));
    const trusted = await extendTrust(owner, kept, notes.keyholders.filter((card) => !gone.has(card.id)));
    const after = { owner, trusted, removed };
    // Nothing is remembered about an owner without keyholders, so that the first ones can still be taken as given.
    if (Object.keys(trusted).length + removed.length > 0 && JSON.stringify(after) !== JSON.stringify(before)) await this.folder.write(name, after);
    return after;
  }
}
