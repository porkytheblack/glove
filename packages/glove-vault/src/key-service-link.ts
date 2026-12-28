// Asking the key service, wherever it runs: in the executor's process or in
// one of its own. The host passes sealed things along and opens none of them.

import { VaultError } from "./errors.js";
import type { Approval, ChannelReply, TrustNotes, VaultChannel } from "./messages.js";
import type { Keyholder, KeyholderCard, KeyServiceCard, Release, SealedItem, SealedSave } from "./protocol.js";
import type { VaultState } from "./store.js";

export class KeyServiceLink {
  /** Whether it runs in a process of its own. When it doesn't, it and the executor stop together. */
  readonly apart: boolean;
  private readonly owner: string;
  private readonly channel: VaultChannel;
  private readonly problem: (error: unknown) => void;
  private known: Promise<KeyServiceCard | undefined> | undefined;

  constructor(owner: string, channel: VaultChannel, apart: boolean, problem: (error: unknown) => void) {
    this.owner = owner;
    this.channel = channel;
    this.apart = apart;
    this.problem = problem;
  }

  /** The service's public half, or undefined when there is no key service. */
  card(): Promise<KeyServiceCard | undefined> {
    this.known ??= this.channel.request({ type: "executor.hello" })
      .then(({ key_service }) => key_service ? this.channel.request({ type: "keyholder.service", owner: this.owner }) : undefined)
      .catch((error: unknown) => {
        this.known = undefined;
        throw error;
      });
    return this.known;
  }

  /**
   * The service as one of the vault's ways in. Undefined when there is none,
   * when the vault doesn't know it, and when it can't be reached: then one of
   * the owner's devices has to answer.
   */
  async keyholder(state: VaultState): Promise<Keyholder | undefined> {
    try {
      return await this.find(state);
    } catch (error) {
      this.problem(error);
      return undefined;
    }
  }

  async answer(state: VaultState, release: Release, item: SealedItem, approval: Approval): Promise<ChannelReply<"release.ask">> {
    const { vault_key } = await this.mustHave(state);
    return this.channel.request({ type: "release.ask", release, item, approval, vault_key, ...trustNotes(state) });
  }

  async makeItem(state: VaultState, save: SealedSave, version: number): Promise<SealedItem> {
    const { vault_key } = await this.mustHave(state);
    return this.channel.request({ type: "item.put", owner: this.owner, save, version, vault_key, ...trustNotes(state) });
  }

  private async find(state: VaultState): Promise<Keyholder | undefined> {
    if (!state.keyholders.some((entry) => entry.kind === "service")) return undefined;
    const card = await this.card();
    return state.keyholders.find((entry) => entry.id === card?.id);
  }

  private async mustHave(state: VaultState): Promise<Keyholder> {
    const keyholder = await this.find(state);
    if (!keyholder) throw new VaultError("no_key_service", "This vault has no key service that is one of its keyholders.");
    return keyholder;
  }
}

/** The keyholders as an executor needs them: who they are, without their copies of the vault key. */
export function trustNotes(state: Pick<VaultState, "keyholders" | "removed_keyholders">): TrustNotes {
  return { keyholders: state.keyholders.map(cardOf), removed: state.removed_keyholders };
}

export function cardOf({ id, kind, name, public_key, signing_key, voucher }: KeyholderCard): KeyholderCard {
  return { id, kind, name, public_key, signing_key, voucher };
}
