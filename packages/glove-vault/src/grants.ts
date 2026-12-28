// Grants: standing permissions. A keyholder signs each one, so an agent, a
// web page or a line written into the database can't make one.

import { isPlainObject } from "./canonical.js";
import { VaultError } from "./errors.js";
import { isId, newId } from "./ids.js";
import type { Grant, KeyholderCard, Release, VaultItemKind } from "./protocol.js";
import { signMessage, verifyMessage } from "./signatures.js";
import type { Signer } from "./trust.js";

export type GrantInput = Pick<Grant, "agent" | "item" | "field" | "destinations" | "task">;

export async function makeGrant(signer: Signer, input: GrantInput, now: Date = new Date()): Promise<Grant> {
  const grant = {
    id: newId("grn"),
    agent: input.agent, item: input.item, field: input.field, destinations: [...input.destinations], task: input.task,
    created_by: signer.id, created_at: now.toISOString(),
  };
  return { ...grant, signature: await signMessage(signer.key, "grant", grant) };
}

/** Whether the keyholder with this signing key made this grant as it stands. */
export async function grantSignedBy(grant: Grant, signingKey: string): Promise<boolean> {
  const { signature, ...message } = grant;
  return verifyMessage(signingKey, "grant", message, signature);
}

/** Whether one of these keyholders made this grant as it stands. */
export async function grantStands(grant: Grant, keyholders: ReadonlyArray<Pick<KeyholderCard, "id" | "signing_key">>): Promise<boolean> {
  const maker = keyholders.find((keyholder) => keyholder.id === grant.created_by);
  return maker !== undefined && await grantSignedBy(grant, maker.signing_key);
}

/**
 * Whether a grant answers a release. `where` is the release's destination by
 * its short name. It never does for work the owner did not start: a stranger's
 * message must not spend the owner's standing permission.
 */
export function grantCovers(grant: Grant, release: Release, where: string): boolean {
  return release.owner_started === true
    && grant.agent === release.agent
    && grant.item === release.item
    && grant.field === release.field
    && grant.destinations.includes(where)
    && (grant.task === null || grant.task === release.task);
}

/** Every card payment is approved on its own, and a passkey's owner has to be there. */
export function canBeGranted(kind: VaultItemKind): boolean {
  return kind !== "card" && kind !== "passkey";
}

/** Check a grant's shape. Throws `bad_grant`. */
export function checkGrant(value: unknown): Grant {
  const text = (entry: unknown): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= 2000;
  if (
    !isPlainObject(value) || !isId("grn", value.id) || !isId("vlt", value.item) || !isId("key", value.created_by)
    || !text(value.agent) || !text(value.field) || !text(value.created_at) || !text(value.signature)
    || !Array.isArray(value.destinations) || !value.destinations.length || value.destinations.length > 50 || !value.destinations.every(text)
    || !(value.task === null || text(value.task))
  ) {
    throw new VaultError("bad_grant", "The grant isn't complete.");
  }
  const { id, agent, item, field, destinations, task, created_by, created_at, signature } = value as unknown as Grant;
  return { id, agent, item, field, destinations: [...destinations], task, created_by, created_at, signature };
}
