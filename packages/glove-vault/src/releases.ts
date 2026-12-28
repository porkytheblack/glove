// What a keyholder does with a release: check that it is what it says, open
// the one field, and seal it to the executor's one-time key. A phone, a
// browser and the key service all go through here.

import { releaseBinding, digestOf } from "./bound.js";
import { fromUtf8, wipe, type Bytes } from "./bytes.js";
import { isPlainObject } from "./canonical.js";
import { dataToSign, destinationAllowed } from "./destinations.js";
import { VaultError } from "./errors.js";
import { isId } from "./ids.js";
import { fieldsOf, openField, signsOnly, sourceField, type VaultKey } from "./items.js";
import type { Release, ReleaseAnswer, SealedItem } from "./protocol.js";
import { sealToKey, type SealedToKey } from "./seal.js";
import { signWith } from "./signing-items.js";
import { signMessage, verifyMessage } from "./signatures.js";
import type { SiteRules } from "./sites.js";
import { readTotpSeed, totpCode } from "./totp.js";
import type { Signer } from "./trust.js";
import { withUnseenShown } from "./words.js";

/** Everything the executor signs: all of the release but its state, which changes. */
export function releaseMessage(release: Omit<Release, "state" | "signature">): Record<string, unknown> {
  const { id, owner, item, field, title, agent, agent_name, task, tool, call, owner_started, destination, purpose, executor_key, executor, created_at, expires_at } = release;
  return { id, owner, item, field, title, agent, agent_name, task, tool, call, owner_started, destination, purpose, executor_key, executor, created_at, expires_at };
}

/** Whether the executor with this long-term key made this release as it stands. */
export async function releaseSignedBy(release: Release, executor: string): Promise<boolean> {
  return release.executor === executor && verifyMessage(executor, "release", releaseMessage(release), release.signature);
}

export interface ReleaseCheck {
  readonly owner: string;
  /** The long-term public keys of the executors this keyholder remembers. */
  readonly executors: ReadonlyArray<string>;
  readonly rules?: Pick<SiteRules, "testing">;
  readonly now?: Date;
}

/**
 * Everything a keyholder can check before it opens anything. The server that
 * carried the release here is not taken at its word: the signature says which
 * executor holds the one-time key, and the item says where it may go.
 */
export async function checkRelease(release: Release, item: SealedItem, check: ReleaseCheck): Promise<void> {
  if (!check.executors.includes(release.executor) || !await releaseSignedBy(release, release.executor)) {
    throw new VaultError("unknown_executor", "This release was not made by an executor this keyholder remembers.");
  }
  if (release.owner !== check.owner || release.item !== item.id) throw new VaultError("no_such_item", "The release is for another item.");
  if (!(Date.parse(release.expires_at) > (check.now ?? new Date()).getTime())) throw new VaultError("expired", "The release ran out.");
  const { kind, binds } = item.labels;
  if (kind === "card") throw new VaultError("pay_only", "A card can't be released on its own.");
  if (kind === "passkey") throw new VaultError("not_accepted", "Passkeys can't be used here yet.");
  if (!fieldsOf(item).includes(release.field)) throw new VaultError("wrong_field", "The item has no such field.");
  if (signsOnly(kind) !== (release.destination.kind === "sign")) throw new VaultError("wrong_field", "A key only signs, and nothing but a key does.");
  if (!destinationAllowed(binds, release.destination, check.rules)) throw new VaultError("wrong_destination", "The item is saved for another place.");
}

/**
 * Open the released field and seal it to the one-time key. For a one-time code
 * that is the current code, never the seed. For a key it is the finished
 * signature, never the key.
 */
export async function sealRelease(vaultKey: VaultKey, item: SealedItem, release: Release, now: Date = new Date()): Promise<SealedToKey> {
  const source = await openField(vaultKey, item, sourceField(item.labels.kind, release.field));
  let value: Bytes | undefined;
  try {
    value = await valueToRelease(item, release, source, now);
    const binding = releaseBinding(release.id, release.item, release.field, await digestOf(release.destination));
    return await sealToKey(release.executor_key, binding, value);
  } finally {
    wipe(source, value);
  }
}

async function valueToRelease(item: SealedItem, release: Release, source: Bytes, now: Date): Promise<Bytes> {
  if (signsOnly(item.labels.kind)) return signWith(source, dataToSign(release.destination));
  if (item.labels.kind === "login" && release.field === "totp") {
    const seed = readTotpSeed(source);
    try {
      return await totpCode(seed, now);
    } finally {
      wipe(seed.secret);
    }
  }
  return source;
}

// ─── Answers ──────────────────────────────────────────────────────────────────

export async function signAnswer(
  signer: Signer,
  answer: Pick<ReleaseAnswer, "release" | "decision" | "via" | "sealed">,
): Promise<ReleaseAnswer> {
  const message = {
    release: answer.release, decision: answer.decision, via: checkVia(answer.via), keyholder: signer.id,
    ...(answer.sealed ? { sealed: answer.sealed } : {}),
  };
  return { ...message, signature: await signMessage(signer.key, "answer", message) };
}

export async function answerSignedBy(answer: ReleaseAnswer, signingKey: string): Promise<boolean> {
  const { signature, ...message } = answer;
  return verifyMessage(signingKey, "answer", message, signature);
}

/** Check an answer's shape and keep only the names it should have. Throws `bad_answer`. */
export function checkAnswer(value: unknown): ReleaseAnswer {
  const base64url = (text: unknown): text is string => typeof text === "string" && /^[A-Za-z0-9_-]+$/.test(text);
  if (
    !isPlainObject(value) || !isId("rel", value.release) || !isId("key", value.keyholder) || !base64url(value.signature)
    || (value.decision !== "allow" && value.decision !== "decline")
  ) {
    throw new VaultError("bad_answer", "The answer isn't complete.");
  }
  const { sealed } = value;
  if ((value.decision === "allow") !== (sealed !== undefined)) throw new VaultError("bad_answer", "A yes carries the sealed value and a no carries nothing.");
  if (sealed !== undefined && !(isPlainObject(sealed) && base64url(sealed.enc) && base64url(sealed.ct))) throw new VaultError("bad_answer", "The value isn't sealed.");
  return {
    release: value.release, decision: value.decision, via: checkVia(value.via), keyholder: value.keyholder,
    ...(sealed ? { sealed: { enc: (sealed as unknown as SealedToKey).enc, ct: (sealed as unknown as SealedToKey).ct } } : {}),
    signature: value.signature,
  };
}

/** `via` ends up in the log, so it is one short word. */
export function checkVia(via: unknown): string {
  if (typeof via !== "string" || !/^[a-z][a-z0-9 _-]{0,39}$/.test(via)) throw new VaultError("bad_answer", "How it was approved is one short word, such as tap or face.");
  return via;
}

/**
 * What a `sign` release asks to have signed, for the prompt. Undefined when it
 * isn't text. A character nobody would see is written out, such as `⟨U+202E⟩`,
 * so that what the person reads is what is signed.
 */
export function textToSign(release: Release): string | undefined {
  if (release.destination.kind !== "sign") return undefined;
  try {
    return withUnseenShown(fromUtf8(dataToSign(release.destination)));
  } catch {
    return undefined;
  }
}
