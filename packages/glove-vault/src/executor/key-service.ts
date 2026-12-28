// The key service: a keyholder that works with nobody around. It holds the
// owner's private key in a file and opens one field at a time, for a release
// that a person or a grant allowed. Whoever runs this process can open the
// vault, and so can another program of the same operating-system user.

import { saveBinding, vaultKeyBinding } from "../bound.js";
import { copyBytes, fromBase64url, toBase64url, wipe, type Bytes } from "../bytes.js";
import { destinationName } from "../destinations.js";
import { VaultError } from "../errors.js";
import { canBeGranted, checkGrant, grantCovers, grantSignedBy, makeGrant } from "../grants.js";
import { generateKeyPair, publicKeyBytes } from "../hpke.js";
import { newId } from "../ids.js";
import { checkLabels, labelsDigest, sealValues, type VaultKey } from "../items.js";
import type { ChannelReply, ChannelRequests, TrustNotes } from "../messages.js";
import type { KeyServiceCard, LockedVaultKey, SealedItem } from "../protocol.js";
import { checkRelease, checkVia, sealRelease, signAnswer } from "../releases.js";
import { openFromKey } from "../seal.js";
import { generateSigningPair, signingKeyFromPkcs8, signingPublicKey } from "../signatures.js";
import { copySignedBy } from "../trust.js";
import { ownerFile, type PrivateFolder } from "./files.js";
import type { TrustStore } from "./trust-store.js";

type Request<T extends keyof ChannelRequests> = ChannelRequests[T]["request"];

/** What the key file holds. Both private keys are PKCS#8 in base64url. */
interface StoredKeys extends KeyServiceCard {
  readonly owner: string;
  readonly private_key: string;
  readonly signing_private_key: string;
}

interface OwnerKeys {
  readonly card: KeyServiceCard;
  readonly open: CryptoKey;
  readonly sign: CryptoKey;
}

export interface KeyServiceOptions {
  readonly folder: PrivateFolder;
  readonly trust: TrustStore;
  /** The executors whose releases it answers, by long-term public key. */
  readonly executors: ReadonlyArray<string>;
  readonly testing: boolean;
}

/** Answered releases to remember. Each can be answered once, and a release only lives for minutes. */
const REMEMBERED = 10_000;

export class KeyService {
  private readonly options: KeyServiceOptions;
  private readonly owners = new Map<string, Promise<OwnerKeys>>();
  private readonly answered = new Set<string>();

  constructor(options: KeyServiceOptions) {
    this.options = options;
  }

  async card(owner: string): Promise<KeyServiceCard> {
    return (await this.keys(owner)).card;
  }

  async answer(request: Request<"release.ask">): Promise<ChannelReply<"release.ask">> {
    const { release, item, approval } = request;
    // Everything is checked again here. The agent's process says who approved, but not what may be opened for it.
    await checkRelease(release, item, { owner: release.owner, executors: this.options.executors, rules: { testing: this.options.testing } });
    const keys = await this.keys(release.owner);
    const where = await destinationName(release.destination);
    let via: string;
    if ("grant" in approval) {
      const grant = checkGrant(approval.grant);
      const signingKey = await this.options.trust.keyOf(release.owner, grant.created_by, request);
      if (!canBeGranted(item.labels.kind) || !grantCovers(grant, release, where) || !await grantSignedBy(grant, signingKey)) {
        throw new VaultError("bad_grant", "The grant doesn't cover this release. Ask the person.");
      }
      via = "grant";
    } else {
      if (typeof approval.by !== "string" || !approval.by) throw new VaultError("bad_answer", "Nobody is named as the one who approved it.");
      if (approval.remember === "task" && release.task === null) throw new VaultError("no_task", "This work has no task to allow it for.");
      if (approval.remember && !canBeGranted(item.labels.kind)) throw new VaultError("bad_grant", "This has to be approved each time.");
      via = checkVia(approval.via);
    }

    if (this.answered.has(release.id)) throw new VaultError("release_over", "That release was answered already.");
    this.answered.add(release.id);
    if (this.answered.size > REMEMBERED) this.answered.delete(this.answered.values().next().value!);
    // Written down before anything is opened, so there is no opening without a line about it.
    await this.options.folder.append("openings.jsonl", {
      at: new Date().toISOString(), owner: release.owner, item: release.item, field: release.field, release: release.id, where,
      ...("grant" in approval ? { grant: approval.grant.id } : { by: approval.by, via }),
    });

    const signer = { id: keys.card.id, key: keys.sign };
    const sealed = await this.withVaultKey(keys, release.owner, request, (vaultKey) => sealRelease(vaultKey, item, release));
    const answer = await signAnswer(signer, { release: release.id, decision: "allow", via, sealed });
    if ("grant" in approval || !approval.remember) return { answer };
    const grant = await makeGrant(signer, {
      agent: release.agent, item: release.item, field: release.field, destinations: [where],
      task: approval.remember === "task" ? release.task : null,
    });
    return { answer, grant };
  }

  /** Make an item from values that were sealed to this service on the person's device. */
  async makeItem(request: Request<"item.put">): Promise<SealedItem> {
    const { owner, save, version } = request;
    const keys = await this.keys(owner);
    // The seal is bound to the labels the person saw: with any others it doesn't open. The device and the vault
    // both checked them for shared endings, with a list this process may not have.
    const labels = checkLabels(save.labels, { testing: this.options.testing, isSharedSuffix: () => false });
    const digest = await labelsDigest(labels);
    const values: Record<string, Bytes> = {};
    try {
      for (const [field, sealed] of Object.entries(save.sealed_fields)) {
        values[field] = await openFromKey({ privateKey: keys.open, publicKey: keys.card.public_key }, saveBinding(save.id, field, digest), sealed)
          .catch(() => { throw new VaultError("bad_item", "The values were sealed for another item, other labels or another key service."); });
      }
      return await this.withVaultKey(keys, owner, request, (vaultKey) => sealValues(vaultKey, { id: save.id, version, labels }, values));
    } finally {
      wipe(...Object.values(values));
    }
  }

  private async withVaultKey<T>(
    keys: OwnerKeys, owner: string, { vault_key: locked, ...notes }: { readonly vault_key: LockedVaultKey } & TrustNotes, use: (vaultKey: VaultKey) => Promise<T>,
  ): Promise<T> {
    if (!("sealed" in locked)) throw new VaultError("bad_keyholder", "That is not the key service's copy of the vault key.");
    // The host carries this copy and could seal a key of its own to this service. What a person saved next would be locked with a key the host has.
    const signingKey = await this.options.trust.keyOf(owner, locked.by, notes).catch(() => undefined);
    if (!signingKey || !await copySignedBy(owner, keys.card.id, locked, signingKey)) {
      throw new VaultError("no_keyholder", "The key service doesn't know who made its copy of the vault key, so it doesn't open it.");
    }
    const bytes = await openFromKey(
      { privateKey: keys.open, publicKey: keys.card.public_key },
      vaultKeyBinding(keys.card.id, locked.version),
      locked.sealed,
    ).catch(() => { throw new VaultError("no_keyholder", "The key service can't open this vault. It may have lost its key file."); });
    try {
      return await use({ bytes, version: locked.version });
    } finally {
      wipe(bytes);
    }
  }

  private keys(owner: string): Promise<OwnerKeys> {
    if (typeof owner !== "string" || !owner) throw new VaultError("not_set_up", "The owner is missing.");
    const known = this.owners.get(owner);
    if (known) return known;
    const loading = this.load(owner);
    this.owners.set(owner, loading);
    loading.catch(() => this.owners.delete(owner));
    return loading;
  }

  private async load(owner: string): Promise<OwnerKeys> {
    const name = ownerFile("keys", owner);
    const stored = await this.options.folder.read<StoredKeys>(name) ?? await this.options.folder.writeOnce(name, await newKeys(owner));
    const [open, sign] = [fromBase64url(stored.private_key), fromBase64url(stored.signing_private_key)];
    try {
      return {
        card: { id: stored.id, public_key: stored.public_key, signing_key: stored.signing_key },
        open: await crypto.subtle.importKey("pkcs8", copyBytes(open), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
        sign: await signingKeyFromPkcs8(sign),
      };
    } finally {
      wipe(open, sign);
    }
  }
}

async function newKeys(owner: string): Promise<StoredKeys> {
  const [open, sign] = [await generateKeyPair(true), await generateSigningPair(true)];
  const pkcs8 = async (key: CryptoKey) => toBase64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", key)));
  return {
    owner, id: newId("key"),
    public_key: toBase64url(await publicKeyBytes(open.publicKey)), private_key: await pkcs8(open.privateKey),
    signing_key: await signingPublicKey(sign.publicKey), signing_private_key: await pkcs8(sign.privateKey),
  };
}
