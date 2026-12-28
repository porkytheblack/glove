// What a device does with a vault: make its key, open it, seal items into it,
// answer releases and let other devices in. WebCrypto only, so it runs in a
// browser as it does in Node.

import { passkeyBinding, recoveryBinding, saveBinding, signerBinding, vaultKeyBinding } from "./bound.js";
import { copyBytes, randomBytes, toBase64url, wipe, type Bytes } from "./bytes.js";
import { describeDestination, destinationName } from "./destinations.js";
import { VaultError } from "./errors.js";
import { grantCovers, grantSignedBy, canBeGranted, makeGrant } from "./grants.js";
import { generateKeyPair, publicKeyBytes } from "./hpke.js";
import { newId } from "./ids.js";
import { checkLabels, checkValues, labelsDigest, openField, ownBytes, relockItem, sealValues, type VaultKey } from "./items.js";
import type {
  Grant, ItemLabels, Keyholder, KeyholderCard, KeyholderRemoval, KeyServiceCard, Release, ReleaseAnswer, ReleaseDestination, SealedItem, SealedSave,
  SecretVaultKey, SignedVaultKey,
} from "./protocol.js";
import { readRecoveryCode } from "./recovery.js";
import { checkRelease, sealRelease, signAnswer, textToSign } from "./releases.js";
import { KEY_BYTES, openFromKey, openWithSecret, sealToKey, sealWithSecret } from "./seal.js";
import { publicKeyOf } from "./signing-items.js";
import { generateSigningPair, signingKeyFromPkcs8, signingPublicKey } from "./signatures.js";
import type { SiteRules } from "./sites.js";
import { readTotpSeed } from "./totp.js";
import { copySignedBy, isMember, proveMember, signCopy, vouchFor, type Signer, type TrustedKeys } from "./trust.js";

// ─── Keys of a device ─────────────────────────────────────────────────────────

/** The public half of a device's keys: what another device needs to let it in. */
export interface DeviceCard {
  readonly id: string;
  readonly name: string;
  readonly public_key: string;
  readonly signing_key: string;
}

/**
 * A device's keys. The private halves can't be taken out of this browser or
 * process. Keep the whole object in IndexedDB, which stores such keys as they
 * are.
 */
export interface DeviceKey extends DeviceCard {
  readonly open: CryptoKey;
  readonly sign: CryptoKey;
}

export async function createDeviceKey(name: string): Promise<DeviceKey> {
  const [open, sign] = [await generateKeyPair(), await generateSigningPair()];
  return {
    id: newId("key"), name,
    public_key: toBase64url(await publicKeyBytes(open.publicKey)),
    signing_key: await signingPublicKey(sign.publicKey),
    open: open.privateKey, sign: sign.privateKey,
  };
}

/** A way in to give a vault. */
export type WayIn =
  | { readonly device: DeviceKey | DeviceCard }
  /** `prf` is the value the passkey gave back for the PRF extension at a real sign-in. */
  | { readonly passkey: { readonly name: string; readonly prf: Uint8Array } }
  /** A code from `newRecoveryCode`. */
  | { readonly recovery: string }
  | { readonly service: KeyServiceCard };

/** What opens a vault that already exists. */
export type VaultSecret =
  | { readonly device: DeviceKey }
  | { readonly prf: Uint8Array }
  | { readonly recovery: string };

/**
 * What a device keeps between visits, next to its own key. An open vault says
 * what to keep (`memory`). Nothing in it is secret, but it has to come from
 * the device's own storage: a server could answer anything.
 */
export interface DeviceMemory {
  /**
   * The long-term public keys of the executors it believes. Read the key from
   * the application once, when the device joins: a release signed by any other
   * is refused.
   */
  readonly executors?: ReadonlyArray<string>;
  /**
   * The keyholders it believes, by id with the key their signatures are
   * checked with. A device that joins starts with the one that let it in,
   * whose key the person compared with `pairingCode`.
   */
  readonly trusted?: TrustedKeys;
  /** The newest vault key it has seen. An older copy is refused. */
  readonly vault_key_version?: number;
}

export interface KeyholderOptions extends SiteRules, DeviceMemory {}

// ─── Making and opening a vault ───────────────────────────────────────────────

/**
 * Make a vault's key on this device and lock a copy for each way in. Give at
 * least two: when the only one is lost, nobody can open the vault again. Say
 * so to the person before they save anything.
 *
 * Send `keyholders` to the application (`vault.addKeyholder`). `vault` is the
 * open vault, for this device to go on with.
 */
export async function createVaultKeys(
  owner: string,
  ways: ReadonlyArray<WayIn>,
  options: KeyholderOptions = {},
): Promise<{ readonly keyholders: ReadonlyArray<Keyholder>; readonly vault: UnlockedVault }> {
  if (ways.length < 2) throw new VaultError("needs_two_ways_in", "A vault needs two ways in, such as this device and a recovery code.");
  const vaultKey: VaultKey = { bytes: randomBytes(KEY_BYTES), version: 1 };
  const made = await Promise.all(ways.map((way) => makeWayIn(way, vaultKey)));
  // Somebody has to vouch for the others, and a key service only ever gets its public half here.
  const first = made.find((entry) => entry.signer);
  if (!first?.signer) throw new VaultError("bad_keyholder", "One of the ways in must be this device, a passkey or a recovery code.");
  const keyholders = await Promise.all(made.map((entry) => finishKeyholder(owner, entry, first.signer!, vaultKey)));
  wipe(...made.map((entry) => entry === first ? undefined : entry.secret));
  return { keyholders, vault: openedVault(owner, vaultKey, first.signer, first.secret, options) };
}

/**
 * Open a vault with one of its ways in. Throws `wrong_code` or `no_keyholder`
 * when it doesn't fit. For a device, pass what it remembers with the options:
 * without that it believes only a copy of the vault key it made itself, and
 * throws `untrusted_keyholder` for any other.
 */
export async function unlockVault(owner: string, keyholder: Keyholder, secret: VaultSecret, options: KeyholderOptions = {}): Promise<UnlockedVault> {
  const { id, vault_key: locked } = keyholder;
  if (locked.version < (options.vault_key_version ?? 1)) throw new VaultError("vault_changed", "This device has seen a newer key of this vault. It doesn't open an older one.");
  if ("device" in secret) {
    const { device } = secret;
    if (device.id !== id || !("sealed" in locked)) throw cannotOpen();
    const { trusted = {} } = options;
    const signingKey = locked.by === id ? device.signing_key : Object.hasOwn(trusted, locked.by) ? trusted[locked.by] : undefined;
    // Whoever knows this device's public key can seal a vault key of their own to it, and would read everything that is saved with it.
    if (!signingKey || !await copySignedBy(owner, id, locked, signingKey)) {
      throw new VaultError("untrusted_keyholder", "This device doesn't know who made its copy of the vault key. Give it what it remembered, or let it in again.");
    }
    const bytes = await openFromKey({ privateKey: device.open, publicKey: device.public_key }, vaultKeyBinding(id, locked.version), locked.sealed).catch(() => { throw cannotOpen(); });
    return openedVault(owner, { bytes, version: locked.version }, { id, key: device.sign }, undefined, options, { [locked.by]: signingKey });
  }
  if (!("secret" in locked)) throw cannotOpen();
  const own = "prf" in secret ? prfBytes(secret.prf) : await readRecoveryCode(secret.recovery);
  try {
    const bytes = await openWithSecret(own, bindingFor(keyholder.kind, locked.version), locked.secret);
    const signer = await openWithSecret(own, signerBinding(id, locked.version), locked.signer);
    const key = await signingKeyFromPkcs8(signer);
    wipe(signer);
    return openedVault(owner, { bytes, version: locked.version }, { id, key }, own, options);
  } catch {
    wipe(own);
    throw "prf" in secret ? cannotOpen() : new VaultError("wrong_code", "That recovery code doesn't open this vault.");
  }
}

/** A vault while this device holds it open. */
export interface UnlockedVault {
  readonly owner: string;
  /** The keyholder it was opened as. */
  readonly keyholder: string;
  /**
   * What this device should keep for its next visit. `keyholders` is the
   * application's list. Only those are taken over that somebody who can open
   * the vault let in, and the one that made this device's copy of the vault
   * key always stays. Ask again whenever the keyholders change.
   */
  memory(keyholders: ReadonlyArray<Keyholder>): Promise<Required<DeviceMemory>>;
  /**
   * Seal what the person typed into an item. For a save request pass its `id`.
   * To change an item pass its `id` and a `version` one higher.
   */
  sealItem(input: SaveValues & { readonly id?: string; readonly version?: number }): Promise<SealedItem>;
  /** Open a field to show it to its owner. Overwrite the bytes when done. */
  openField(item: SealedItem, field: string): Promise<Uint8Array>;
  /** Check a release and say what its prompt must show. Throws instead of showing something that isn't so. */
  review(release: Release, item: SealedItem): Promise<ReleaseReview>;
  /**
   * The person said yes. `remember` makes a grant as well: `task` for the rest
   * of the task, `always` until they remove it. Send the answer first, then
   * the grant. A new grant is offered for every release that still waits, and
   * this one would be answered twice.
   */
  allow(release: Release, item: SealedItem, choice: { readonly via: string; readonly remember?: "task" | "always" }): Promise<{ readonly answer: ReleaseAnswer; readonly grant?: Grant }>;
  /**
   * Answer for a grant, without a prompt. `keyholders` is the application's
   * list. Throws `bad_grant` when the grant doesn't cover the release or
   * nobody in the vault made it: then ask the person.
   */
  allowByGrant(release: Release, item: SealedItem, grant: Grant, keyholders: ReadonlyArray<Keyholder>): Promise<ReleaseAnswer>;
  decline(release: Release, via: string): Promise<ReleaseAnswer>;
  /** Let somebody else in. For another device, have the person compare `pairingCode` on both screens first. */
  addKeyholder(way: WayIn): Promise<Keyholder>;
  /**
   * Take keyholders away: a new vault key, and every item and every other way
   * in locked with it. A passkey or a recovery code that isn't here to be
   * locked again goes too, unless `secrets` has it. They are listed in
   * `removal.removed`; `add` can put a new one in at the same time.
   *
   * Throws `untrusted_keyholder` for one that nobody in the vault let in: it
   * would be handed the new key. Find out how it got into the list, and put
   * it in `remove` too.
   *
   * Go on with the returned `vault` once the application took the removal.
   */
  removeKeyholder(input: {
    readonly remove: ReadonlyArray<string>;
    readonly keyholders: ReadonlyArray<Keyholder>;
    readonly items: ReadonlyArray<SealedItem>;
    readonly secrets?: Readonly<Record<string, { readonly prf: Uint8Array } | { readonly recovery: string }>>;
    readonly add?: ReadonlyArray<WayIn>;
  }): Promise<{ readonly removal: KeyholderRemoval; readonly vault: UnlockedVault }>;
  /** Overwrite the vault key. Nothing works after this. */
  close(): void;
}

export interface SaveValues {
  readonly labels: ItemLabels;
  /** The secret fields as typed, and any label the owner wants sealed, such as `username`. */
  readonly values: Readonly<Record<string, string | Uint8Array>>;
}

/** What a prompt must show, checked against the release's signature and the item's own sealed labels. */
export interface ReleaseReview {
  readonly agent: string;
  readonly title: string;
  readonly field: string;
  /** The destination the executor saw. */
  readonly destination: ReleaseDestination;
  readonly where: string;
  /** The agent's own words. Show them as such. */
  readonly purpose: string | null;
  /** For a signature: what will be signed, when it is text. A character nobody would see is written out, such as `⟨U+202E⟩`. */
  readonly signs?: string;
  /** False when something other than the owner started this work. */
  readonly ownerStarted: boolean;
  /** Whether "for this task" and "always" can be offered. */
  readonly canRemember: { readonly task: boolean; readonly always: boolean };
}

/**
 * Seal typed values to a key service, on a device that doesn't hold the vault
 * key itself. For a save request from `vault.saves()` pass its `id`, with the
 * labels as the person saw and perhaps changed them. For a new value of an
 * item pass the item's `id`. Without one it is a new item.
 */
export async function sealSave(
  input: { readonly id?: string } & SaveValues,
  service: Pick<KeyServiceCard, "public_key">,
  rules: SiteRules = {},
): Promise<SealedSave> {
  const save = { ...input, id: input.id ?? newId("vlt") };
  const values = ownValues(save.values);
  try {
    const labels = await finishLabels(save.labels, values, rules);
    const digest = await labelsDigest(labels);
    const sealed = await Promise.all(Object.entries(values).map(async ([name, value]) =>
      [name, await sealToKey(service.public_key, saveBinding(save.id, name, digest), value)] as const));
    return { id: save.id, labels, sealed_fields: Object.fromEntries(sealed) };
  } finally {
    wipe(...Object.values(values));
  }
}

// ─── The open vault ───────────────────────────────────────────────────────────

/** `maker` is who made this device's copy of the vault key. An incomplete list must not make the device forget it, or the vault wouldn't open again. */
function openedVault(owner: string, vaultKey: VaultKey, signer: Signer, secret: Bytes | undefined, options: KeyholderOptions, maker: TrustedKeys = {}): UnlockedVault {
  let closed = false;
  const key = (): VaultKey => {
    if (closed) throw new VaultError("no_keyholder", "This vault was closed. Open it again.");
    return vaultKey;
  };
  const check = async (release: Release, item: SealedItem) => {
    if (!options.executors?.length) throw new VaultError("unknown_executor", "This device remembers no executor. Give it the executor's public key when it joins.");
    await checkRelease(release, item, { owner, executors: options.executors, rules: options });
  };

  return {
    owner,
    keyholder: signer.id,

    async sealItem({ labels, values: typed, id, version }) {
      const values = ownValues(typed);
      try {
        return await sealValues(key(), { id, version, labels: await finishLabels(labels, values, options) }, values);
      } finally {
        wipe(...Object.values(values));
      }
    },

    openField: (item, field) => openField(key(), item, field),

    async review(release, item) {
      await check(release, item);
      // Opening the item proves its title and its sites. The key itself is not used for anything yet.
      await relockItem(key(), key(), item);
      const signs = textToSign(release);
      const remember = canBeGranted(item.labels.kind);
      return {
        agent: release.agent_name ?? release.agent, title: item.labels.title, field: release.field,
        destination: release.destination, where: describeDestination(release.destination), purpose: release.purpose,
        ...(signs === undefined ? {} : { signs }), ownerStarted: release.owner_started,
        canRemember: { task: remember && release.task !== null, always: remember },
      };
    },

    async allow(release, item, { via, remember }) {
      await check(release, item);
      if (remember === "task" && release.task === null) throw new VaultError("no_task", "This work has no task to allow it for.");
      const sealed = await sealRelease(key(), item, release);
      const answer = await signAnswer(signer, { release: release.id, decision: "allow", via, sealed });
      if (!remember) return { answer };
      if (!canBeGranted(item.labels.kind)) throw new VaultError("bad_grant", "This has to be approved each time.");
      const grant = await makeGrant(signer, {
        agent: release.agent, item: release.item, field: release.field,
        destinations: [await destinationName(release.destination)], task: remember === "task" ? release.task : null,
      });
      return { answer, grant };
    },

    async memory(keyholders) {
      const trusted: Record<string, string> = { ...maker };
      for (const keyholder of keyholders) if (await isMember(key(), owner, keyholder)) trusted[keyholder.id] = keyholder.signing_key;
      return { executors: options.executors ?? [], trusted, vault_key_version: key().version };
    },

    async allowByGrant(release, item, grant, keyholders) {
      await check(release, item);
      const maker = keyholders.find((keyholder) => keyholder.id === grant.created_by);
      if (
        !maker || !await isMember(key(), owner, maker) || !await grantSignedBy(grant, maker.signing_key)
        || !canBeGranted(item.labels.kind) || !grantCovers(grant, release, await destinationName(release.destination))
      ) {
        throw new VaultError("bad_grant", "The grant doesn't cover this release. Ask the person.");
      }
      return signAnswer(signer, { release: release.id, decision: "allow", via: "grant", sealed: await sealRelease(key(), item, release) });
    },

    decline: (release, via) => signAnswer(signer, { release: release.id, decision: "decline", via }),

    async addKeyholder(way) {
      const made = await makeWayIn(way, key());
      wipe(made.secret);
      return finishKeyholder(owner, made, signer, key());
    },

    async removeKeyholder({ remove, keyholders, items, secrets = {}, add = [] }) {
      const old = key();
      if (remove.includes(signer.id)) throw new VaultError("bad_keyholder", "A keyholder can't take itself away. Open the vault another way first.");
      const next: VaultKey = { bytes: randomBytes(KEY_BYTES), version: old.version + 1 };
      const removed = new Set(remove);
      const staying: Array<Made> = [];
      for (const keyholder of keyholders) {
        if (removed.has(keyholder.id)) continue;
        // The list comes from the application, and the new key is about to be sealed to the public keys in it.
        if (!await isMember(old, owner, keyholder)) {
          throw new VaultError("untrusted_keyholder", `Nobody who can open this vault let ${JSON.stringify(keyholder.name)} in. Find out how it got into the list, and take it away too.`);
        }
        const given = Object.hasOwn(secrets, keyholder.id) ? secrets[keyholder.id] : undefined;
        const again = await lockAgain(keyholder, next, keyholder.id === signer.id ? secret : undefined, given);
        if (again) staying.push({ ...keyholder, vault_key: again });
        else removed.add(keyholder.id);
      }
      const made = await Promise.all(add.map((way) => makeWayIn(way, next)));
      wipe(...made.map((entry) => entry.secret));
      const item_keys: Record<string, { version: number; locked_key: SealedItem["locked_key"] }> = {};
      for (const item of items) {
        item_keys[item.id] = {
          version: item.version,
          locked_key: await relockItem(old, next, item).catch(() => { throw new VaultError("bad_item", `The item ${item.id} can't be opened. Delete it, then try again.`); }),
        };
      }
      return {
        removal: {
          removed: [...removed], vault_key_version: next.version, item_keys,
          // Everybody is vouched for anew, because the one who first did it may be the one who goes.
          keyholders: await Promise.all([...staying, ...made].map((entry) => finishKeyholder(owner, entry, signer, next))),
        },
        vault: openedVault(owner, next, signer, secret && copyBytes(secret), options),
      };
    },

    close() {
      closed = true;
      wipe(vaultKey.bytes, secret);
    },
  };
}

// ─── Ways in ──────────────────────────────────────────────────────────────────

/** A copy of the vault key before anybody signed it. */
type Copy = Pick<SignedVaultKey, "version" | "sealed"> | SecretVaultKey;

/** A keyholder before anybody vouched for it. `signer` and `secret` stay on this device. */
interface Made extends Omit<Keyholder, "voucher" | "proof" | "vault_key"> {
  readonly vault_key: Copy;
  readonly signer?: Signer;
  readonly secret?: Bytes;
}

async function makeWayIn(way: WayIn, vaultKey: VaultKey): Promise<Made> {
  const added_at = new Date().toISOString();
  if ("device" in way || "service" in way) {
    const card = "device" in way ? way.device : { ...way.service, name: "Key service" };
    const sealed = await sealToKey(card.public_key, vaultKeyBinding(card.id, vaultKey.version), vaultKey.bytes);
    return {
      id: card.id, kind: "device" in way ? "device" : "service", name: card.name,
      public_key: card.public_key, signing_key: card.signing_key, added_at,
      vault_key: { version: vaultKey.version, sealed },
      ...("device" in way && "sign" in way.device ? { signer: { id: card.id, key: way.device.sign } } : {}),
    };
  }
  const kind = "passkey" in way ? "passkey" : "recovery";
  const secret = "passkey" in way ? prfBytes(way.passkey.prf) : await readRecoveryCode(way.recovery);
  const id = newId("key");
  const pair = await generateSigningPair(true);
  const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const vault_key = await lockWithSecret(kind, id, secret, vaultKey, privateKey);
  const key = await signingKeyFromPkcs8(privateKey);
  wipe(privateKey);
  return {
    id, kind, name: "passkey" in way ? way.passkey.name : "Recovery code",
    public_key: null, signing_key: await signingPublicKey(pair.publicKey), added_at, vault_key,
    signer: { id, key }, secret,
  };
}

async function lockWithSecret(kind: Keyholder["kind"], id: string, secret: Bytes, vaultKey: VaultKey, signer: Uint8Array): Promise<SecretVaultKey> {
  return {
    version: vaultKey.version,
    secret: await sealWithSecret(secret, bindingFor(kind, vaultKey.version), vaultKey.bytes),
    signer: await sealWithSecret(secret, signerBinding(id, vaultKey.version), signer),
  };
}

/** The new vault key, locked for a keyholder that stays. Undefined when that takes a secret nobody gave. */
async function lockAgain(
  keyholder: Keyholder,
  next: VaultKey,
  own: Bytes | undefined,
  given: { readonly prf: Uint8Array } | { readonly recovery: string } | undefined,
): Promise<Copy | undefined> {
  const { id, kind, public_key, vault_key: locked } = keyholder;
  if ("sealed" in locked) {
    if (!public_key) throw new VaultError("bad_keyholder", "A keyholder has no public key.");
    return { version: next.version, sealed: await sealToKey(public_key, vaultKeyBinding(id, next.version), next.bytes) };
  }
  const secret = own ?? (given && ("prf" in given ? prfBytes(given.prf) : await readRecoveryCode(given.recovery)));
  if (!secret) return undefined;
  const signer = await openWithSecret(secret, signerBinding(id, locked.version), locked.signer).catch(() => { throw cannotOpen(); });
  const again = await lockWithSecret(kind, id, secret, next, signer);
  wipe(signer, own ? undefined : secret);
  return again;
}

/** Vouch for a keyholder, to executors and to the other keyholders, and leave out what stays on this device. */
async function finishKeyholder(owner: string, made: Made, by: Signer, vaultKey: VaultKey): Promise<Keyholder> {
  const card: Omit<KeyholderCard, "voucher"> = { id: made.id, kind: made.kind, name: made.name, public_key: made.public_key, signing_key: made.signing_key };
  const { vault_key: copy, added_at } = made;
  return {
    ...card, voucher: await vouchFor(owner, card, by), proof: await proveMember(vaultKey, owner, card),
    vault_key: "sealed" in copy ? await signCopy(owner, made.id, copy, by) : copy, added_at,
  };
}

function bindingFor(kind: Keyholder["kind"], version: number): Bytes {
  return kind === "passkey" ? passkeyBinding(version) : recoveryBinding(version);
}

/** A sign-in without a PRF value looks like a success, so its absence has to be an error of its own. */
function prfBytes(prf: Uint8Array | undefined): Bytes {
  if (!(prf instanceof Uint8Array) || prf.length < 32) {
    throw new VaultError("bad_keyholder", "The passkey gave back no PRF value, so it can't open a vault. Use another way in.");
  }
  return copyBytes(prf);
}

function cannotOpen(): VaultError {
  return new VaultError("no_keyholder", "This keyholder can't open the vault.");
}

// ─── Typed values ─────────────────────────────────────────────────────────────

function ownValues(typed: SaveValues["values"]): Record<string, Bytes> {
  return Object.fromEntries(Object.entries(typed).map(([name, value]) => [name, ownBytes(value)]));
}

/** The labels as they are stored, after the checks that need the typed values. */
async function finishLabels(typed: ItemLabels, values: Readonly<Record<string, Bytes>>, rules: SiteRules): Promise<ItemLabels> {
  const labels = checkLabels(typed, rules);
  checkValues(labels, values);
  if (values.totp) wipe(readTotpSeed(values.totp).secret);
  return labels.kind === "key" ? { ...labels, publicKey: await publicKeyOf(values.private_key!) } : labels;
}
