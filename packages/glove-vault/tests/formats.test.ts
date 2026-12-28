// The formats in docs/vaults.md, read by somebody else: with Node's crypto and
// what the document says, and without this package's code for them. Only HPKE
// comes from the package, where the RFC's numbers and CryptoKit check it.

import assert from "node:assert/strict";
import { createDecipheriv, createHash, createPrivateKey, createPublicKey, hkdfSync, pbkdf2Sync, verify } from "node:crypto";
import { describe, it } from "node:test";
import { z } from "zod";
import { hpkeOpen } from "../src/hpke.js";
import { vaultTool, type Keyholder } from "../src/index.js";
import { createDeviceKey, pairingCode, sealSave, type DeviceKey, type ItemLabels, type Sealed, type SealedToKey } from "../src/keyholder.js";
import { OWNER, world } from "./support/world.js";

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const bytes = (text: string) => Buffer.from(text, "base64url");
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest();

/** RFC 8785, as far as these messages need it. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).sort(([one], [other]) => (one < other ? -1 : 1));
  return `{${entries.map(([name, entry]) => `${JSON.stringify(name)}:${canonical(entry)}`).join(",")}}`;
}
const digest = (value: unknown) => sha256(canonical(value)).toString("base64url");

function openWithKey(key: Uint8Array, { iv, ct }: Sealed, bound: string): Buffer {
  const sealed = bytes(ct);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes(iv)).setAAD(Buffer.from(bound)).setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
}
const openWithSecret = (secret: Uint8Array, sealed: Sealed, bound: string) => openWithKey(Buffer.from(hkdfSync("sha256", secret, "", bound, 32)), sealed, bound);
const openWithDevice = async ({ open, public_key }: DeviceKey, { enc, ct }: SealedToKey, bound: string) =>
  Buffer.from(await hpkeOpen({ privateKey: open, publicKey: bytes(public_key) }, Buffer.from(bound), { enc: bytes(enc), ct: bytes(ct) }));

function signed(publicKey: string, kind: string, message: unknown, signature: string): boolean {
  const point = bytes(publicKey);
  assert.equal(point.length, 65);
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.toString("base64url", 1, 33), y: point.toString("base64url", 33) } });
  return verify("sha256", Buffer.from(`vault.${kind}.signature.v1:${canonical(message)}`), { key, dsaEncoding: "ieee-p1363" }, bytes(signature));
}

/** The first bits of some bytes in groups of four letters. */
function written(data: Uint8Array, letters: number): string {
  const bits = [...data].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return Array.from({ length: letters }, (_, at) => LETTERS[Number.parseInt(bits.slice(at * 5, at * 5 + 5), 2)]).join("").match(/.{4}/g)!.join("-");
}

const labels: ItemLabels = { kind: "login", title: "Airline", username: "jo@example.com", binds: { origins: ["https://airline.example"], tools: ["send"] } };
const PASSWORD = "made-up-password-ü-91";
const send = vaultTool({
  name: "send", description: "Send", inputSchema: z.object({ token: z.string() }),
  accepts: { token: { kinds: ["login"], destination: "tool" } }, handler: new URL("./support/handlers/send.mjs", import.meta.url),
});

describe("the formats in the document", () => {
  it("open a vault from the recovery code on paper, down to a password", async (t) => {
    const { vault, phone, recovery, save } = await world(t, { ways: ["phone", "service"] });
    const { id, version, labels: readable, sealed_fields, locked_key } = await save(labels, { password: PASSWORD });

    const letters = recovery.replaceAll("-", "");
    const code = Buffer.from(BigInt(`0b${[...letters.slice(0, 32)].map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, "0")).join("")}`).toString(16).padStart(40, "0"), "hex");
    assert.equal(written(sha256(Buffer.concat([Buffer.from("vault.recovery.check.v1"), code])), 4), letters.slice(32));

    const keyholders = await vault.keyholders();
    const paper = keyholders.find(({ kind }) => kind === "recovery")!.vault_key as Extract<Keyholder["vault_key"], { secret: Sealed }>;
    const vaultKey = openWithSecret(code, paper.secret, "vault.recovery.v1:1");
    assert.equal(vaultKey.length, 32);
    const itemKey = openWithKey(vaultKey, locked_key, `vault.item.v1:${id}:1`);
    assert.equal(openWithKey(itemKey, sealed_fields.password!, `vault.field.v1:${id}:${version}:password`).toString(), PASSWORD);
    assert.equal(openWithKey(itemKey, sealed_fields.labels!, `vault.field.v1:${id}:${version}:labels`).toString(), canonical(readable));

    for (const { id: keyholder, kind, public_key, signing_key, voucher, proof, vault_key: copy } of keyholders) {
      const identity = { owner: OWNER, id: keyholder, kind, public_key, signing_key };
      assert.equal(openWithKey(vaultKey, proof, `vault.member.v1:${keyholder}:1:${digest(identity)}`).length, 0);
      const by = (name: string) => keyholders.find((entry) => entry.id === name)!.signing_key;
      assert.ok(signed(by(voucher.by), "keyholder", identity, voucher.signature));
      if ("sealed" in copy) {
        assert.ok(signed(by(copy.by), "vault_key", { owner: OWNER, keyholder, version: 1, sealed: copy.sealed }, copy.signature));
      } else {
        const signer = createPrivateKey({ key: openWithSecret(code, copy.signer, `vault.signer.v1:${keyholder}:1`), format: "der", type: "pkcs8" });
        const { x, y } = createPublicKey(signer).export({ format: "jwk" });
        assert.equal(Buffer.concat([Buffer.of(4), bytes(x!), bytes(y!)]).toString("base64url"), signing_key);
      }
    }
    const own = keyholders.find((entry) => entry.id === phone.id)!.vault_key as Extract<Keyholder["vault_key"], { by: string }>;
    assert.deepEqual(await openWithDevice(phone, own.sealed, `vault.key.v1:${phone.id}:1`), vaultKey);
  });

  it("check a release, its answer and a grant", async (t) => {
    const { vault, open, phone, save, call, heard, executor } = await world(t, { ways: ["phone"], executor: { tools: [send], keyService: false } });
    const item = await save(labels, { password: PASSWORD });
    const calling = call("send", { token: { $vault: item.id } });
    const { release } = await heard("release.ask");
    const { state: _, signature, ...rest } = release;
    assert.equal(release.executor, executor.publicKey);
    assert.ok(signed(release.executor, "release", rest, signature));

    const { answer, grant } = await open.allow(release, item, { via: "tap", remember: "always" });
    const { signature: yes, ...said } = answer;
    assert.ok(signed(phone.signing_key, "answer", said, yes));
    const { signature: made, ...granted } = grant!;
    assert.deepEqual(granted.destinations, ["tool:send"]);
    assert.ok(signed(phone.signing_key, "grant", granted, made));
    await vault.answer(answer);
    assert.equal((await calling).ok, true);
  });

  it("open a value on its way to a key service", async () => {
    const service = await createDeviceKey("Key service");
    const { id, labels: shown, sealed_fields } = await sealSave({ labels, values: { password: PASSWORD } }, service);
    assert.equal((await openWithDevice(service, sealed_fields.password!, `vault.save.v1:${id}:password:${digest(shown)}`)).toString(), PASSWORD);
  });

  it("give the short code of two devices", async () => {
    const [one, other] = [await createDeviceKey("Phone"), await createDeviceKey("Laptop")];
    const both = [one, other].map(({ id, public_key, signing_key }) => canonical({ id, public_key, signing_key })).sort().join("\n");
    assert.equal(await pairingCode(one, other), written(pbkdf2Sync(both, "vault.pairing.v1", 300_000, 8, "sha256"), 12));
  });
});
