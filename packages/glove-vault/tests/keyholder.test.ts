// The owner's devices: the ways in to a vault, and what a device does with a
// release. No executor and no store, unless a test needs them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { createVault, MemoryVaultStore, vaultTool, type Keyholder, type KeyholderRemoval, type Release, type SealedItem } from "../src/index.js";
import {
  createDeviceKey, createVaultKeys, newRecoveryCode, newSigningKey, pairingCode, sealSave, unlockVault,
  type DeviceKey, type ItemLabels, type UnlockedVault, type WayIn,
} from "../src/keyholder.js";
import { randomBytes } from "../src/bytes.js";
import { AGENT, OWNER, world } from "./support/world.js";

const send = vaultTool({
  name: "send", description: "Send", inputSchema: z.object({ token: z.string() }),
  accepts: { token: { kinds: ["secret", "login"], destination: "tool" } }, handler: new URL("./support/handlers/send.mjs", import.meta.url),
});
const login: ItemLabels = { kind: "login", title: "Airline", username: "jo@example.com", binds: { origins: ["https://airline.example"], tools: [] } };
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const PASSWORD = "made-up-password-91";

/** A vault with these ways in, opened as the first of them. */
async function made(...ways: ReadonlyArray<WayIn>): Promise<{ keyholders: ReadonlyArray<Keyholder>; vault: UnlockedVault }> {
  return createVaultKeys(OWNER, ways);
}

describe("the ways in", () => {
  it("are at least two, and one of them is on this device", async () => {
    const device = await createDeviceKey("Phone");
    await assert.rejects(made({ device }), { code: "needs_two_ways_in" });
    await assert.rejects(made(), { code: "needs_two_ways_in" });
    const service = await createDeviceKey("Key service");
    const card = { id: service.id, public_key: service.public_key, signing_key: service.signing_key };
    await assert.rejects(made({ service: card }, { device: cardOf(await createDeviceKey("Other")) }), { code: "bad_keyholder" });
  });

  it("all open the same vault: a device, a passkey and a recovery code", async () => {
    const [phone, laptop, recovery, prf] = [await createDeviceKey("Phone"), await createDeviceKey("Laptop"), await newRecoveryCode(), randomBytes(32)];
    const { keyholders, vault } = await made({ device: phone }, { device: cardOf(laptop) }, { passkey: { name: "Jo's passkey", prf } }, { recovery });
    assert.deepEqual(keyholders.map(({ kind, name }) => [kind, name]), [["device", "Phone"], ["device", "Laptop"], ["passkey", "Jo's passkey"], ["recovery", "Recovery code"]]);
    const item = await vault.sealItem({ labels: login, values: { password: PASSWORD } });
    const secrets = [{ device: phone }, { device: laptop }, { prf }, { recovery: recovery.toLowerCase().replaceAll("-", " ") }];
    for (const [at, secret] of secrets.entries()) {
      const again = await unlockVault(OWNER, keyholders[at]!, secret, { trusted: { [phone.id]: phone.signing_key } });
      assert.equal(again.keyholder, keyholders[at]!.id);
      assert.equal(text(await again.openField(item, "password")), PASSWORD);
    }
    // What is stored has neither the values nor anything that opens them.
    const stored = JSON.stringify([keyholders, item]);
    for (const secret of [PASSWORD, recovery, recovery.replaceAll("-", ""), Buffer.from(prf).toString("base64url")]) assert.ok(!stored.includes(secret));
  });

  it("open nothing for the wrong device, passkey or code", async () => {
    const [phone, recovery, prf] = [await createDeviceKey("Phone"), await newRecoveryCode(), randomBytes(32)];
    const { keyholders: [device, passkey, code] } = await made({ device: phone }, { passkey: { name: "Passkey", prf } }, { recovery });
    const other = await createDeviceKey("Other");
    await assert.rejects(unlockVault(OWNER, device!, { device: other }), { code: "no_keyholder" });
    await assert.rejects(unlockVault(OWNER, device!, { device: { ...phone, open: other.open, public_key: other.public_key } }), { code: "no_keyholder" });
    await assert.rejects(unlockVault(OWNER, device!, { device: { ...other, id: phone.id } }), { code: "untrusted_keyholder" });
    await assert.rejects(unlockVault(OWNER, passkey!, { prf: randomBytes(32) }), { code: "no_keyholder" });
    await assert.rejects(unlockVault(OWNER, code!, { recovery: await newRecoveryCode() }), { code: "wrong_code" });
    await assert.rejects(unlockVault(OWNER, code!, { recovery: recovery.slice(0, -1) + (recovery.endsWith("0") ? "1" : "0") }), { code: "wrong_code", message: /letter by letter/ });
    await assert.rejects(unlockVault(OWNER, code!, { recovery: "ABCD-1234" }), { code: "wrong_code", message: /36/ });
    await assert.rejects(unlockVault(OWNER, code!, { device: phone }), { code: "no_keyholder" });
  });

  it("notice a passkey that gave back no PRF value", async () => {
    const device = await createDeviceKey("Phone");
    const without = (prf: unknown) => ({ passkey: { name: "Passkey", prf: prf as Uint8Array } });
    for (const prf of [undefined, null, new Uint8Array(0), new Uint8Array(16)]) await assert.rejects(made({ device }, without(prf)), { code: "bad_keyholder", message: /no PRF value/ });
    const { keyholders } = await made({ device }, without(randomBytes(32)));
    await assert.rejects(unlockVault(OWNER, keyholders[1]!, { prf: undefined as unknown as Uint8Array }), { code: "bad_keyholder", message: /no PRF value/ });
  });

  it("show the same short code on both screens, and another one when a key was swapped", async () => {
    const [phone, laptop, attacker] = [await createDeviceKey("Phone"), await createDeviceKey("Laptop"), await createDeviceKey("Attacker")];
    const code = await pairingCode(phone, cardOf(laptop));
    assert.equal(await pairingCode(laptop, cardOf(phone)), code);
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    assert.notEqual(await pairingCode(phone, { ...cardOf(laptop), signing_key: attacker.signing_key }), code);
    assert.notEqual(await pairingCode(phone, cardOf(attacker)), code);
  });
});

function cardOf({ id, name, public_key, signing_key }: DeviceKey) {
  return { id, name, public_key, signing_key };
}

describe("an open vault", () => {
  it("gives every version of an item a key of its own, and keeps the labels honest", async () => {
    const { vault } = await made({ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() });
    const first = await vault.sealItem({ labels: login, values: { password: PASSWORD } });
    const second = await vault.sealItem({ id: first.id, version: 2, labels: login, values: { password: "made-up-password-92" } });
    assert.notDeepEqual(first.locked_key, second.locked_key);
    // A field of one version doesn't open in the other, even for a holder of the vault key.
    const mixed: SealedItem = { ...second, sealed_fields: { ...second.sealed_fields, password: first.sealed_fields.password! } };
    await assert.rejects(vault.openField(mixed, "password"));
    const moved: SealedItem = { ...first, labels: { ...login, binds: { origins: ["https://evil.example"], tools: [] } } };
    await assert.rejects(vault.openField(moved, "password"), { code: "bad_item", message: /labels are not the ones/ });
    await assert.rejects(vault.openField(first, "totp"), { code: "wrong_field" });
    await assert.rejects(vault.openField(first, "labels"), { code: "wrong_field" });
  });

  it("can seal a username, and then the agent sees only that it is there", async (t) => {
    const { vault, open } = await world(t);
    const { username, ...labels } = login;
    await vault.putItem(await open.sealItem({ labels, values: { password: PASSWORD, username: username! } }));
    const [label] = await vault.list(AGENT.id);
    assert.deepEqual({ ...label, id: 0 }, { id: 0, kind: "login", title: "Airline", fields: ["password", "username"], binds: login.binds, automatic: false });
    await assert.rejects(open.sealItem({ labels: login, values: { password: PASSWORD, username: "jo" } }), { code: "bad_item", message: /not both/ });
  });

  it("refuses what an agent could read the value from, and values that make no sense", async () => {
    const { vault } = await made({ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() });
    const refused = (labels: ItemLabels, values: Record<string, string>, message: RegExp) =>
      assert.rejects(vault.sealItem({ labels, values }), (error: Error & { code?: string }) => {
        assert.equal(error.code, "bad_item");
        assert.match(error.message, message);
        for (const value of Object.values(values)) if (value.length > 3) assert.ok(!error.message.includes(value), error.message);
        return true;
      });
    await refused({ ...login, title: `Airline ${PASSWORD}` }, { password: PASSWORD }, /labels, where the agent would read it/);
    await refused(login, { password: "" }, /empty/);
    await refused(login, { totp: "JBSWY3DPEHPK3PXP" }, /needs a password/);
    await refused(login, { password: PASSWORD, pin: "123456" }, /no field called "pin"/);
    await refused(login, { password: PASSWORD, totp: "not a seed!" }, /./);
    for (const title of ["Air\nline", "\u202eenilriA", "Air\u00adline", "Air\u061cline", "Airline \ud83d"]) {
      await refused({ ...login, title }, { password: PASSWORD }, /can't be shown/);
    }
    await refused({ ...login, binds: { origins: [], tools: [] } }, { password: PASSWORD }, /where the item may be used/);
  });

  it("makes a signing key whose private half never appears", async () => {
    const { vault } = await made({ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() });
    const { privateKey, publicKey } = await newSigningKey();
    const item = await vault.sealItem({ labels: { kind: "key", title: "Deploy key", binds: { origins: [], tools: ["glove_vault_sign"] } }, values: { private_key: privateKey } });
    assert.equal(item.labels.publicKey, publicKey);
    assert.deepEqual(Object.keys(item.sealed_fields).sort(), ["labels", "private_key"]);
    assert.ok(!JSON.stringify(item).includes(Buffer.from(privateKey).toString("base64url").slice(-40)));
  });

  it("does nothing any more once it is closed", async () => {
    const { vault } = await made({ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() });
    const item = await vault.sealItem({ labels: login, values: { password: PASSWORD } });
    vault.close();
    assert.throws(() => vault.openField(item, "password"), { code: "no_keyholder" });
    await assert.rejects(vault.sealItem({ labels: login, values: { password: PASSWORD } }), { code: "no_keyholder" });
  });
});

describe("a release on the owner's device", () => {
  const secret = { kind: "secret", title: "Maps", binds: { origins: [], tools: ["send"] } } as const;

  it("is shown only when an executor the device remembers signed it as it stands", async (t) => {
    const { vault, open, phone, save, call, heard } = await world(t, { ways: ["phone"], executor: { tools: [send], keyService: false } });
    const item = await save(secret, { value: "made-up-token-7741" });
    const waiting = call("send", { token: { $vault: item.id } }, { purpose: "Look up the way", ownerStarted: true, task: "tsk_77" });
    const { release } = await heard("release.ask");
    assert.deepEqual(await open.review(release, item), {
      agent: "Kara", title: "Maps", field: "value", destination: { kind: "tool", tool: "send" }, where: "send", purpose: "Look up the way",
      ownerStarted: true, canRemember: { task: true, always: true },
    });
    const changed: Array<[Partial<Release>, string]> = [
      [{ purpose: "Something else" }, "unknown_executor"], [{ agent_name: "Bank" }, "unknown_executor"], [{ executor_key: phone.public_key }, "unknown_executor"],
      [{ destination: { kind: "tool", tool: "other" } }, "unknown_executor"], [{ expires_at: "2099-01-01T00:00:00.000Z" }, "unknown_executor"],
    ];
    for (const [change, code] of changed) await assert.rejects(open.review({ ...release, ...change }, item), { code }, JSON.stringify(change));
    // The title in the prompt comes from the item's own seal, so a store that was tampered with can't rename it.
    await assert.rejects(open.review(release, { ...item, labels: { ...item.labels, title: "Library card" } }), { code: "bad_item" });
    const keyholders = await vault.keyholders();
    const strangers = await unlockVault(OWNER, keyholders[0]!, { device: phone }, { executors: ["AAAA"], testing: true });
    await assert.rejects(strangers.review(release, item), { code: "unknown_executor" });
    const nobody = await unlockVault(OWNER, keyholders[0]!, { device: phone });
    await assert.rejects(nobody.allow(release, item, { via: "tap" }), { code: "unknown_executor", message: /remembers no executor/ });

    const { answer, grant } = await open.allow(release, item, { via: "face" });
    assert.equal(grant, undefined);
    await assert.rejects(vault.answer({ ...answer, via: "tap" }), { code: "bad_answer" });
    await assert.rejects(vault.answer({ ...answer, keyholder: "key_nobody" }), { code: "untrusted_keyholder" });
    await assert.rejects(vault.answer({ release: release.id } as never), { code: "bad_answer" });
    // The person's phone says yes; the application's own button can't, because no key service could open the value.
    await assert.rejects(vault.decide(release.id, { allow: "once" }, { id: "jo", via: "tap" }), { code: "no_key_service" });
    assert.equal((await vault.answer(answer)).state, "sealed");
    assert.ok((await waiting).ok);
    await assert.rejects(vault.answer(answer), { code: "release_over" });
    const allowed = (await vault.log()).find((entry) => entry.what === "release.allowed")!;
    assert.deepEqual([allowed.who, allowed.how, allowed.keyholder], [phone.id, "face", phone.id]);
  });

  it("can be declined with the device's signature", async (t) => {
    const { vault, open, save, call, heard, phone } = await world(t, { ways: ["phone"], executor: { tools: [send], keyService: false } });
    const item = await save(secret, { value: "made-up-token-7741" });
    const waiting = call("send", { token: { $vault: item.id } });
    const { release } = await heard("release.ask");
    const said = await open.decline(release, "tap");
    await assert.rejects(vault.answer({ ...said, via: "face" }), { code: "bad_answer" });
    assert.equal((await vault.answer(said)).state, "declined");
    const reply = await waiting;
    assert.ok(!reply.ok);
    assert.equal(reply.code, "declined");
    assert.equal((await vault.log()).find((entry) => entry.what === "release.declined")!.who, phone.id);
  });

  it("sealed for another destination does not open", async (t) => {
    const { vault, open, save, call, heard, problems } = await world(t, { ways: ["phone"], executor: { tools: [send], keyService: false } });
    const item = await save(secret, { value: "made-up-token-7741" });
    const [one, two] = [call("send", { token: { $vault: item.id } }), call("send", { token: { $vaultText: ["Bearer ", { $vault: item.id }] } })];
    const first = (await heard("release.ask")).release;
    const second = (await heard("release.ask", (event) => event.release.id !== first.id)).release;
    // A yes for one release, carried to the other: neither the signature nor the seal fits.
    const { answer } = await open.allow(first, item, { via: "tap" });
    await assert.rejects(vault.answer({ ...answer, release: second.id }), { code: "bad_answer" });
    assert.equal((await vault.release(second.id)).state, "pending", "a wrong answer leaves the release open for a right one");
    await vault.answer(answer);
    await vault.answer((await open.allow(second, item, { via: "tap" })).answer);
    assert.ok((await one).ok);
    assert.ok((await two).ok);
    assert.deepEqual(problems, []);
  });
});

describe("keyholders come and go", () => {
  it("lets a new device in from one that is in already, and nobody else", async (t) => {
    const { vault, open, phone, save, heard } = await world(t, { ways: ["phone", "service"] });
    const item = await save(login, { password: PASSWORD });
    const laptop = await createDeviceKey("Laptop");
    const added = await open.addKeyholder({ device: cardOf(laptop) });
    await vault.addKeyholder(added);
    assert.equal((await heard("keyholder.changed", (event) => event.id === laptop.id)).deleted, false);
    const onLaptop = await unlockVault(OWNER, (await vault.keyholders()).find(({ id }) => id === laptop.id)!, { device: laptop }, { trusted: { [phone.id]: phone.signing_key } });
    assert.equal(text(await onLaptop.openField(await vault.item(item.id), "password")), PASSWORD);
    await assert.rejects(vault.addKeyholder(added), { code: "bad_keyholder", message: /already/ });

    const stranger = await createVaultKeys(OWNER, [{ device: await createDeviceKey("Stranger") }, { recovery: await newRecoveryCode() }]);
    await assert.rejects(vault.addKeyholder(stranger.keyholders), { code: "untrusted_keyholder" });
    const renamed = await open.addKeyholder({ device: cardOf(await createDeviceKey("Tablet")) });
    await assert.rejects(vault.addKeyholder({ ...renamed, signing_key: laptop.signing_key }), { code: "untrusted_keyholder" });
    await assert.rejects(vault.addKeyholder({ ...renamed, kind: "service" }), { code: "untrusted_keyholder" });
    await assert.rejects(vault.addKeyholder([]), { code: "bad_keyholder" });
    await assert.rejects(vault.addKeyholder([renamed, renamed]), { code: "bad_keyholder", message: /twice/ });
    await assert.rejects(vault.addKeyholder({ ...renamed, vault_key: { version: 1 } } as never), { code: "bad_keyholder" });
    await assert.rejects(vault.addKeyholder({ ...renamed, proof: undefined } as never), { code: "bad_keyholder" });
    // A copy of the vault key with somebody else's signature is found here, and not only when the device can't open it.
    await assert.rejects(vault.addKeyholder({ ...renamed, vault_key: { ...renamed.vault_key, signature: (added.vault_key as { signature: string }).signature } } as never), { code: "untrusted_keyholder" });
    const added_by = (await vault.log()).find((entry) => entry.what === "keyholder.added")!;
    assert.deepEqual([added_by.who, added_by.keyholder, added_by.title], [open.keyholder, laptop.id, "Laptop"]);
  });

  it("removing one locks every item and every other way in with a new vault key", async (t) => {
    const { vault, open, phone, recovery, save, executor, call, heard } = await world(t, { ways: ["phone", "service"], executor: { tools: [send] } });
    const items = [await save(login, { password: PASSWORD }), await save({ kind: "secret", title: "Maps", binds: { origins: [], tools: ["send"] } }, { value: "made-up-token-7741" })];
    const laptop = await createDeviceKey("Laptop");
    await vault.addKeyholder(await open.addKeyholder({ device: cardOf(laptop) }));
    const before = await vault.keyholders();
    const onLaptop = await unlockVault(OWNER, before.find(({ id }) => id === laptop.id)!, { device: laptop }, { executors: [executor.publicKey], trusted: { [phone.id]: phone.signing_key }, testing: true });
    // The laptop allowed something for good before it was lost.
    const uid = "call_before";
    const waiting = call("send", { token: { $vault: items[1]!.id } }, { uid, ownerStarted: true });
    const { release } = await heard("release.ask");
    const { answer, grant } = await onLaptop.allow(release, items[1]!, { via: "tap", remember: "always" });
    await vault.putGrant(grant!);
    await vault.answer(answer);
    assert.ok((await waiting).ok);

    const input = { remove: [laptop.id], keyholders: before, items: await vault.items() };
    const { removal, vault: next } = await open.removeKeyholder({ ...input, secrets: { [before.find(({ kind }) => kind === "recovery")!.id]: { recovery } } });
    assert.deepEqual(Object.keys(removal.item_keys).sort(), items.map(({ id }) => id).sort());
    const refused = async (change: Partial<KeyholderRemoval>, code: string) => assert.rejects(vault.removeKeyholder({ ...removal, ...change }), { code });
    await refused({ item_keys: {} }, "vault_changed");
    await refused({ item_keys: { ...removal.item_keys, [items[0]!.id]: { version: 2, locked_key: removal.item_keys[items[0]!.id]!.locked_key } } }, "vault_changed");
    await refused({ keyholders: removal.keyholders.slice(1) }, "vault_changed");
    await refused({ keyholders: before }, "bad_keyholder");
    await refused({ removed: ["key_nobody"] }, "no_such_keyholder");
    await refused({ vault_key_version: 3 }, "vault_changed");
    assert.equal((await vault.keyholders()).length, 4, "nothing changed yet");
    await vault.removeKeyholder(removal);

    const after = await vault.items();
    for (const item of after) {
      const old = items.find(({ id }) => id === item.id)!;
      assert.equal(item.locked_key.vault_key_version, 2);
      assert.notEqual(item.locked_key.ct, old.locked_key.ct);
      assert.deepEqual(item.sealed_fields, old.sealed_fields, "the fields themselves stay as they are");
      await assert.rejects(onLaptop.openField(item, "labels"), { code: "vault_changed" });
      // Even with the versions made to look right, the old vault key opens nothing.
      await assert.rejects(onLaptop.openField({ ...item, locked_key: { ...item.locked_key, vault_key_version: 1 } }, old.labels.kind === "login" ? "password" : "value"));
    }
    assert.deepEqual((await vault.keyholders()).map(({ kind }) => kind).sort(), ["device", "recovery", "service"]);
    assert.deepEqual((await vault.keyholders()).map(({ vault_key }) => vault_key.version), [2, 2, 2]);
    assert.deepEqual(await vault.grants(), [], "what the lost device allowed for good ends with it");
    for (const secret of [{ device: phone }, { recovery }]) {
      const way = (await vault.keyholders()).find(({ kind }) => kind === ("device" in secret ? "device" : "recovery"))!;
      const again = await unlockVault(OWNER, way, secret);
      assert.equal(text(await again.openField(after.find(({ labels }) => labels.kind === "login")!, "password")), PASSWORD);
    }

    // The laptop is out: it can't answer, can't come back with the same key, and can't let others in.
    const later = call("send", { token: { $vault: items[1]!.id } }, { uid: "call_after", ownerStarted: true });
    const asked = await heard("release.ask", (event) => event.release.call === "call_after");
    await assert.rejects(vault.answer(await onLaptop.decline(asked.release, "tap")), { code: "untrusted_keyholder" });
    await assert.rejects(vault.addKeyholder(await onLaptop.addKeyholder({ device: cardOf(await createDeviceKey("Friend")) })), { code: "untrusted_keyholder" });
    await assert.rejects(vault.addKeyholder(await next.addKeyholder({ device: cardOf(laptop) })), { code: "untrusted_keyholder", message: /removed/ });
    await assert.rejects(vault.putItem(await onLaptop.sealItem({ labels: login, values: { password: PASSWORD } })), { code: "vault_changed" });
    // The phone and the key service go on with the new key.
    await vault.decide(asked.release.id, { allow: "once" }, { id: "jo", via: "tap" });
    assert.ok((await later).ok);
    await vault.putItem(await next.sealItem({ labels: { ...login, title: "Railway" }, values: { password: PASSWORD } }));
    const log = await vault.log();
    assert.deepEqual(log.filter((entry) => entry.what === "keyholder.removed").map(({ who, title }) => [who, title]), [[phone.id, "Laptop"]]);
    assert.equal(log.find((entry) => entry.what === "grant.ended")!.how, "the keyholder that made it was removed");
  });

  it("hands the new vault key to nobody the server put into the list", async () => {
    const [phone, laptop, spy] = await Promise.all(["Phone", "Laptop", "Spy"].map((name) => createDeviceKey(name)));
    const recovery = await newRecoveryCode();
    const { keyholders, vault } = await made({ device: phone! }, { recovery });
    const second = await vault.addKeyholder({ device: cardOf(laptop!) });
    const all = [...keyholders, second];
    const { public_key, signing_key } = spy!;
    const theirs = await createVaultKeys(OWNER, [{ device: spy! }, { recovery: await newRecoveryCode() }]);
    const remove = (list: ReadonlyArray<Keyholder>, gone: ReadonlyArray<string>) => vault.removeKeyholder({ remove: gone, keyholders: list, items: [], secrets: { [keyholders[1]!.id]: { recovery } } });
    const lists: Record<string, ReadonlyArray<Keyholder>> = {
      "one of its own": [...all, theirs.keyholders[0]!],
      "one with somebody else's proof": [...all, { ...second, id: spy!.id, public_key, signing_key }],
      "its own key in the laptop's place": [...keyholders, { ...second, public_key }],
      "its own key in the phone's place": [{ ...keyholders[0]!, public_key }, keyholders[1]!, second],
      "another key to check signatures with": [...keyholders, { ...second, signing_key }],
    };
    for (const [what, list] of Object.entries(lists)) await assert.rejects(remove(list, []), { code: "untrusted_keyholder" }, what);
    // Once the person takes it away as well, everything goes on.
    const { removal } = await remove(lists["one of its own"]!, [spy!.id]);
    assert.deepEqual(removal.keyholders.map(({ id }) => id), all.map(({ id }) => id));

    // A recovery code has nothing to remember, and still tells them apart.
    const onPaper = await unlockVault(OWNER, keyholders[1]!, { recovery });
    await assert.rejects(onPaper.removeKeyholder({ remove: [phone!.id], keyholders: lists["one of its own"]!, items: [] }), { code: "untrusted_keyholder", message: /Spy/ });
    const later = await onPaper.removeKeyholder({ remove: [phone!.id], keyholders: all, items: [] });
    assert.deepEqual(later.removal.keyholders.map(({ id }) => id).sort(), [keyholders[1]!.id, laptop!.id].sort());
  });

  it("opens no vault key that somebody else made up, nor one from before a removal", async () => {
    const [phone, laptop, tablet, spy] = await Promise.all(["Phone", "Laptop", "Tablet", "Spy"].map((name) => createDeviceKey(name)));
    const { keyholders, vault } = await made({ device: phone! }, { recovery: await newRecoveryCode() });
    const trusted = { [phone!.id]: phone!.signing_key };
    const second = await vault.addKeyholder({ device: cardOf(laptop!) });
    // A new device believes the one whose code the person compared, and not whoever the server names.
    await assert.rejects(unlockVault(OWNER, second, { device: laptop! }), { code: "untrusted_keyholder" });
    await assert.rejects(unlockVault(OWNER, second, { device: laptop! }, { trusted: { [phone!.id]: spy!.signing_key } }), { code: "untrusted_keyholder" });
    const onLaptop = await unlockVault(OWNER, second, { device: laptop! }, { trusted });

    // The server knows both devices' public keys, and seals a vault key of its own to them.
    const theirs = await createVaultKeys(OWNER, [{ device: spy! }, { device: cardOf(phone!) }, { device: cardOf(laptop!) }]);
    await assert.rejects(unlockVault(OWNER, theirs.keyholders[1]!, { device: phone! }, { trusted }), { code: "untrusted_keyholder" });
    await assert.rejects(unlockVault(OWNER, theirs.keyholders[2]!, { device: laptop! }, { trusted }), { code: "untrusted_keyholder" });
    for (const by of [phone!.id, laptop!.id]) {
      await assert.rejects(unlockVault(OWNER, { ...second, vault_key: { ...theirs.keyholders[2]!.vault_key, by } as never }, { device: laptop! }, { trusted }), { code: "untrusted_keyholder" });
    }
    // A signature counts for the owner and the keyholder it was made for.
    await assert.rejects(unlockVault("somebody else", second, { device: laptop! }, { trusted }), { code: "untrusted_keyholder" });
    await assert.rejects(unlockVault(OWNER, { ...keyholders[0]!, vault_key: second.vault_key }, { device: phone! }, { trusted }), { code: "untrusted_keyholder" });

    // The laptop takes the tablet away. The phone knows the laptop from its last visit, and never opens the old key again.
    const third = await vault.addKeyholder({ device: cardOf(tablet!) });
    const before = await vault.memory([...keyholders, second, third]);
    const { removal } = await onLaptop.removeKeyholder({ remove: [tablet!.id], keyholders: [...keyholders, second, third], items: [] });
    const own = removal.keyholders.find(({ id }) => id === phone!.id)!;
    await assert.rejects(unlockVault(OWNER, own, { device: phone! }, { trusted }), { code: "untrusted_keyholder" }, "it never heard of the laptop");
    const now = await (await unlockVault(OWNER, own, { device: phone! }, before)).memory(removal.keyholders);
    await assert.rejects(unlockVault(OWNER, keyholders[0]!, { device: phone! }, now), { code: "vault_changed" });
    assert.ok(await unlockVault(OWNER, own, { device: phone! }, now));
    // A list with nobody in it doesn't lock the phone out: it keeps the one that made its copy.
    const kept = await (await unlockVault(OWNER, own, { device: phone! }, now)).memory([]);
    assert.deepEqual(kept, { executors: [], trusted: { [laptop!.id]: laptop!.signing_key }, vault_key_version: 2 });
    assert.ok(await unlockVault(OWNER, own, { device: phone! }, kept));
  });

  it("opens no older vault with a passkey or a recovery code either, where a newer one was seen", async () => {
    const [phone, laptop, prf, recovery] = [await createDeviceKey("Phone"), await createDeviceKey("Laptop"), randomBytes(32), await newRecoveryCode()];
    const { keyholders, vault } = await made({ device: phone }, { device: cardOf(laptop) }, { passkey: { name: "Passkey", prf } }, { recovery });
    const [, , passkey, code] = keyholders;
    const { removal } = await vault.removeKeyholder({ remove: [laptop.id], keyholders, items: [], secrets: { [passkey!.id]: { prf }, [code!.id]: { recovery } } });
    for (const [old, secret] of [[passkey!, { prf }], [code!, { recovery }]] as const) {
      const own = removal.keyholders.find(({ id }) => id === old.id)!;
      const seen = await (await unlockVault(OWNER, own, secret)).memory(removal.keyholders);
      assert.equal(seen.vault_key_version, 2);
      await assert.rejects(unlockVault(OWNER, old, secret, seen), { code: "vault_changed" });
      // Without that memory nothing tells the two apart, and the README says so.
      assert.ok(await unlockVault(OWNER, old, secret));
    }
  });

  it("tells a device what to remember, from what only somebody in the vault could have made", async () => {
    const [phone, laptop, spy] = await Promise.all(["Phone", "Laptop", "Spy"].map((name) => createDeviceKey(name)));
    const { keyholders, vault } = await createVaultKeys(OWNER, [{ device: phone! }, { recovery: await newRecoveryCode() }], { executors: ["BExecutor"] });
    const second = await vault.addKeyholder({ device: cardOf(laptop!) });
    const theirs = await createVaultKeys(OWNER, [{ device: spy! }, { recovery: await newRecoveryCode() }]);
    const all = [...keyholders, second];
    const { trusted, ...rest } = await vault.memory([...all, ...theirs.keyholders]);
    assert.deepEqual(rest, { executors: ["BExecutor"], vault_key_version: 1 });
    assert.deepEqual(trusted, Object.fromEntries(all.map(({ id, signing_key }) => [id, signing_key])));
    assert.deepEqual((await vault.memory([{ ...second, signing_key: spy!.signing_key }])).trusted, {});
    // A keyholder that was removed has a proof made with the old key, however often the server still lists it.
    const { removal, vault: next } = await vault.removeKeyholder({ remove: [laptop!.id], keyholders: all, items: [], add: [{ recovery: await newRecoveryCode() }] });
    const after = await next.memory([...removal.keyholders, second]);
    assert.deepEqual(Object.keys(after.trusted), removal.keyholders.map(({ id }) => id));
    assert.equal(after.vault_key_version, 2);
  });

  it("keeps two ways in, whatever is removed", async (t) => {
    const { vault, open, phone, save } = await world(t, { ways: ["phone"], executor: { keyService: false } });
    await save(login, { password: PASSWORD });
    const keyholders = await vault.keyholders();
    const input = { keyholders, items: await vault.items() };
    // The recovery code isn't here to be locked again, so it goes, and one way in would be left.
    const alone = await open.removeKeyholder({ ...input, remove: [keyholders[1]!.id] });
    await assert.rejects(vault.removeKeyholder(alone.removal), { code: "needs_two_ways_in" });
    await assert.rejects(open.removeKeyholder({ ...input, remove: [phone.id] }), { code: "bad_keyholder", message: /itself/ });
    const recovery = await newRecoveryCode();
    const { removal } = await open.removeKeyholder({ ...input, remove: [keyholders[1]!.id], add: [{ recovery }] });
    await vault.removeKeyholder(removal);
    const now = await vault.keyholders();
    assert.deepEqual(now.map(({ kind }) => kind), ["device", "recovery"]);
    const again = await unlockVault(OWNER, now[1]!, { recovery });
    assert.equal(text(await again.openField((await vault.items())[0]!, "password")), PASSWORD);
  });

  it("holds no item before there are two of them", async (t) => {
    const { vault, open, executor } = await world(t, { ways: ["phone"], empty: true });
    const item = await open.sealItem({ labels: login, values: { password: PASSWORD } });
    await assert.rejects(vault.putItem(item), { code: "needs_two_ways_in" });
    const [first, second] = (await createVaultKeys(OWNER, [{ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() }])).keyholders;
    const other = createVault({ owner: OWNER, store: new MemoryVaultStore(), executor, testing: true });
    // The second of them is vouched for by the first, so it can't be the only one.
    await assert.rejects(other.addKeyholder(second!), { code: "untrusted_keyholder" });
    await other.addKeyholder(first!);
    await assert.rejects(other.completeSave(await sealSave({ labels: login, values: { password: PASSWORD } }, (await other.keyService())!)), { code: "needs_two_ways_in" });
    await other.addKeyholder(second!);
    await assert.rejects(other.completeSave(await sealSave({ labels: login, values: { password: PASSWORD } }, (await other.keyService())!)), { code: "no_key_service" });
  });
});
