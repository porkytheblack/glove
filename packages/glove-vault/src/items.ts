// Items: what each kind keeps sealed, what an agent may read about it, and
// the sealing itself. Every version of an item has a key of its own, each
// field is sealed with that key, and the key is sealed with the vault key.

import { copyBytes, fromUtf8, randomBytes, utf8, wipe, type Bytes } from "./bytes.js";
import { digestOf, fieldBinding, itemKeyBinding } from "./bound.js";
import { canonicalJson, isPlainObject } from "./canonical.js";
import { VaultError } from "./errors.js";
import { isId, newId } from "./ids.js";
import { isItemKind } from "./marks.js";
import type { ItemLabels, SealedItem, VaultBinds, VaultItemKind, VaultItemLabel } from "./protocol.js";
import { KEY_BYTES, openWithKey, sealWithKey } from "./seal.js";
import { siteToSave, type SiteRules } from "./sites.js";
import { hasUnseen } from "./words.js";

// ─── What each kind has ───────────────────────────────────────────────────────

/** The secret fields of each kind. The first is the main one: every item has it. */
const SECRETS: Readonly<Record<VaultItemKind, ReadonlyArray<string>>> = {
  login: ["password", "totp"],
  secret: ["value"],
  card: ["number"],
  key: ["private_key"],
  passkey: ["private_key"],
};

/** Labels the owner may choose to seal. The title and the places it may be used stay readable: every prompt needs them. */
const SEALABLE: Readonly<Record<VaultItemKind, ReadonlyArray<string>>> = {
  login: ["username"],
  secret: [],
  card: ["brand", "last4", "expiry"],
  key: [],
  passkey: ["username", "site"],
};

/** The sealed copy of an item's labels, which proves the readable ones to whoever opens it. */
const LABELS_FIELD = "labels";

/** What is released for a private key: something it signed, never the key. */
export const SIGNATURE_FIELD = "signature";

const TEXT_LABELS = ["username", "brand", "last4", "expiry", "publicKey", "site"] as const;

export function signsOnly(kind: VaultItemKind): boolean {
  return kind === "key" || kind === "passkey";
}

/** What a reference without a field means. */
export function mainField(kind: VaultItemKind): string {
  return signsOnly(kind) ? SIGNATURE_FIELD : SECRETS[kind][0]!;
}

/** The fields a reference to this item can name. */
export function fieldsOf(item: Pick<SealedItem, "labels" | "sealed_fields">): ReadonlyArray<string> {
  if (signsOnly(item.labels.kind)) {
    return [SIGNATURE_FIELD, ...SEALABLE[item.labels.kind].filter((field) => Object.hasOwn(item.sealed_fields, field))];
  }
  return Object.keys(item.sealed_fields).filter((field) => field !== LABELS_FIELD);
}

/** The item as its agent sees it. */
export function labelOf(item: SealedItem, automatic: boolean): VaultItemLabel {
  const { kind, title, binds, ...rest } = item.labels;
  return {
    id: item.id, kind, title, ...rest,
    fields: [...fieldsOf(item)],
    binds: { origins: [...binds.origins], tools: [...binds.tools] },
    automatic,
  };
}

/** What stands in a result where a value was: `‹Airline password›`. */
export function placeholderFor(title: string, field: string): string {
  // The marks around it belong to this text alone, so a title can't forge the end of it.
  return `‹${title.replace(/[‹›\u0000-\u001f\u007f]/g, "").trim()} ${field}›`;
}

// ─── Checking what came in ────────────────────────────────────────────────────

/**
 * Labels in the one form that is stored, digested and compared: known names
 * only, sites reduced to their origins. Throws `bad_item` or `bad_site`.
 */
export function checkLabels(labels: unknown, rules: SiteRules = {}): ItemLabels {
  if (!isPlainObject(labels)) throw badItem("An item needs labels.");
  if (!isItemKind(labels.kind)) throw badItem("An item is a login, a secret, a card, a key or a passkey.");
  const texts: Record<string, string> = {};
  for (const name of TEXT_LABELS) {
    if (labels[name] !== undefined) texts[name] = checkText(labels[name], `The ${name}`, 500);
  }
  if (texts.last4 !== undefined && !/^\d{4}$/.test(texts.last4)) throw badItem("The last digits of a card are exactly four digits.");
  const binds = checkBinds(labels.binds, rules);
  // A card is paid with, wherever its owner agrees each time. Everything else has to be saved for somewhere, or it could never be used.
  if (labels.kind !== "card" && !binds.origins.length && !binds.tools.length) {
    throw badItem("Say where the item may be used: a site, or a tool by name.");
  }
  return { kind: labels.kind, title: checkText(labels.title, "The title", 200), ...texts, binds };
}

function checkBinds(binds: unknown, rules: SiteRules): VaultBinds {
  const { origins = [], tools = [] } = isPlainObject(binds) ? binds : {};
  if (!Array.isArray(origins) || !Array.isArray(tools)) throw badItem("The places an item may be used are two lists: origins and tools.");
  if (origins.length + tools.length > 50) throw badItem("An item can be saved for at most 50 places.");
  return {
    origins: [...new Set(origins.map((origin: unknown) => siteToSave(String(origin), rules)))],
    tools: [...new Set(tools.map((tool: unknown) => {
      if (typeof tool !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool)) throw badItem("A tool is named with letters, digits, dots, dashes and underscores.");
      return tool;
    }))],
  };
}

function checkText(value: unknown, what: string, longest: number): string {
  if (typeof value !== "string" || !value.trim()) throw badItem(`${what} can't be empty.`);
  if (value.length > longest) throw badItem(`${what} is too long.`);
  if (hasUnseen(value)) throw badItem(`${what} has a character that can't be shown.`);
  return value.trim();
}

/** Check an item somebody hands to the vault, which can't open it. Throws `bad_item` or `bad_site`. */
export function checkSealedItem(item: unknown, rules: SiteRules = {}): SealedItem {
  if (!isPlainObject(item) || !isId("vlt", item.id)) throw badItem("The item has no id.");
  if (!Number.isSafeInteger(item.version) || (item.version as number) < 1) throw badItem("The item has no version.");
  const labels = checkLabels(item.labels, rules);
  const { sealed_fields: fields, locked_key: key } = item;
  if (!isPlainObject(fields) || !isPlainObject(key) || !isSealed(key) || !Number.isSafeInteger(key.vault_key_version)) throw badItem("The item isn't sealed.");
  const allowed = new Set([LABELS_FIELD, ...SECRETS[labels.kind], ...SEALABLE[labels.kind].filter((name) => !(name in labels))]);
  for (const [name, sealed] of Object.entries(fields)) {
    if (!allowed.has(name)) throw badItem(`A ${labels.kind} has no field called ${JSON.stringify(name.slice(0, 40))}.`);
    if (!isSealed(sealed)) throw badItem("A field of the item isn't sealed.");
  }
  for (const name of [LABELS_FIELD, SECRETS[labels.kind][0]!]) {
    if (!Object.hasOwn(fields, name)) throw badItem("A field of the item is missing.");
  }
  return {
    id: item.id, version: item.version as number, labels,
    sealed_fields: Object.fromEntries(Object.entries(fields).map(([name, sealed]) => [name, { iv: (sealed as { iv: string }).iv, ct: (sealed as { ct: string }).ct }])),
    locked_key: { vault_key_version: key.vault_key_version as number, iv: key.iv as string, ct: key.ct as string },
  };
}

function isSealed(value: unknown): boolean {
  const base64url = (text: unknown) => typeof text === "string" && /^[A-Za-z0-9_-]+$/.test(text);
  return isPlainObject(value) && base64url(value.iv) && base64url(value.ct);
}

/**
 * Check the values typed for an item. Returns the names of its sealed fields.
 * It says what is wrong without repeating anything that was typed.
 */
export function checkValues(labels: ItemLabels, values: Readonly<Record<string, Uint8Array>>): ReadonlyArray<string> {
  const names = Object.keys(values);
  const allowed = [...SECRETS[labels.kind], ...SEALABLE[labels.kind]];
  for (const name of names) {
    if (!allowed.includes(name)) throw badItem(`A ${labels.kind} has no field called ${JSON.stringify(name.slice(0, 40))}.`);
    if (name in labels) throw badItem(`The ${name} can be a label or a sealed field, not both.`);
    if (!values[name]!.length) throw badItem(`The ${name} is empty.`);
    if (values[name]!.length > 64 * 1024) throw badItem(`The ${name} is too long.`);
  }
  if (!names.includes(SECRETS[labels.kind][0]!)) throw badItem(`A ${labels.kind} needs a ${SECRETS[labels.kind][0]!}.`);
  if (!signsOnly(labels.kind)) for (const name of names) checkTextValue(labels, name, values[name]!);
  return names;
}

/** A value reaches its destination as text, and a label that repeats it would show it to every agent. */
function checkTextValue(labels: ItemLabels, name: string, value: Uint8Array): void {
  let text: string;
  try {
    text = fromUtf8(value);
  } catch {
    throw badItem(`The ${name} isn't text.`);
  }
  if (text.length < 4) return;
  const readable = [labels.title, ...TEXT_LABELS.map((label) => labels[label] ?? "")];
  if (readable.some((label) => label.includes(text))) throw badItem(`The ${name} is also in one of the labels, where the agent would read it.`);
}

// ─── Sealing and opening ──────────────────────────────────────────────────────

/** The vault key and its version, while somebody holds it open. */
export interface VaultKey {
  readonly bytes: Bytes;
  readonly version: number;
}

/** Seal values into an item. `version` is one more than the item it replaces has, or 1. */
export async function sealValues(
  vaultKey: VaultKey,
  item: { readonly id?: string; readonly version?: number; readonly labels: ItemLabels },
  values: Readonly<Record<string, Uint8Array>>,
): Promise<SealedItem> {
  checkValues(item.labels, values);
  const id = item.id ?? newId("vlt");
  const version = item.version ?? 1;
  const itemKey = randomBytes(KEY_BYTES);
  try {
    const all: Array<[string, Uint8Array]> = [...Object.entries(values), [LABELS_FIELD, utf8(canonicalJson(item.labels))]];
    return {
      id, version, labels: item.labels,
      sealed_fields: Object.fromEntries(await Promise.all(all.map(async ([name, value]) =>
        [name, await sealWithKey(itemKey, fieldBinding(id, version, name), value)] as const))),
      locked_key: await lockItemKey(vaultKey, id, itemKey),
    };
  } finally {
    wipe(itemKey);
  }
}

async function lockItemKey(vaultKey: VaultKey, id: string, itemKey: Uint8Array): Promise<SealedItem["locked_key"]> {
  return { vault_key_version: vaultKey.version, ...await sealWithKey(vaultKey.bytes, itemKeyBinding(id, vaultKey.version), itemKey) };
}

/**
 * Open one item with the vault key and hand its key to `use`. Fails when the
 * readable labels are not the ones that were sealed with it: then somebody
 * changed where the item may be used, or what it is called.
 */
async function withItemKey<T>(vaultKey: VaultKey, item: SealedItem, use: (itemKey: Bytes) => Promise<T>): Promise<T> {
  if (item.locked_key.vault_key_version !== vaultKey.version) throw new VaultError("vault_changed", "The item was locked with another vault key.");
  const itemKey = await openWithKey(vaultKey.bytes, itemKeyBinding(item.id, vaultKey.version), item.locked_key);
  try {
    const sealedLabels = item.sealed_fields[LABELS_FIELD];
    const own = sealedLabels && fromUtf8(await openWithKey(itemKey, fieldBinding(item.id, item.version, LABELS_FIELD), sealedLabels));
    if (own !== canonicalJson(item.labels)) throw badItem("The item's labels are not the ones it was saved with.");
    return await use(itemKey);
  } finally {
    wipe(itemKey);
  }
}

/** Open one sealed field. The caller overwrites what it gets back. */
export async function openField(vaultKey: VaultKey, item: SealedItem, field: string): Promise<Bytes> {
  return withItemKey(vaultKey, item, async (itemKey) => {
    const sealed = Object.hasOwn(item.sealed_fields, field) ? item.sealed_fields[field] : undefined;
    if (!sealed || field === LABELS_FIELD) throw new VaultError("wrong_field", "The item has no such field.");
    return openWithKey(itemKey, fieldBinding(item.id, item.version, field), sealed);
  });
}

/** The name of the sealed field that a released field comes from. */
export function sourceField(kind: VaultItemKind, field: string): string {
  return signsOnly(kind) && field === SIGNATURE_FIELD ? SECRETS[kind][0]! : field;
}

/** Lock an item's key with another vault key. Its fields stay as they are. */
export async function relockItem(from: VaultKey, to: VaultKey, item: SealedItem): Promise<SealedItem["locked_key"]> {
  return withItemKey(from, item, (itemKey) => lockItemKey(to, item.id, itemKey));
}

/** The digest of the labels a person saw while typing: what a value on its way to a key service is bound to. */
export async function labelsDigest(labels: ItemLabels): Promise<string> {
  return digestOf(labels);
}

/** A text or bytes as bytes this package may overwrite. */
export function ownBytes(value: string | Uint8Array): Bytes {
  return typeof value === "string" ? utf8(value) : copyBytes(value);
}

function badItem(message: string): VaultError {
  return new VaultError("bad_item", message);
}
