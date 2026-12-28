import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { concat, fromBase64url, fromUtf8, randomBytes, toBase64url, utf8, wipe } from "../src/bytes.js";
import {
  digestOf, fieldBinding, itemKeyBinding, memberBinding, passkeyBinding, recoveryBinding, releaseBinding, saveBinding, signerBinding, vaultKeyBinding,
} from "../src/bound.js";
import { canonicalJson } from "../src/canonical.js";
import { generateKeyPair, hpkeOpen, hpkeSeal, publicKeyBytes } from "../src/hpke.js";
import { deriveKey, openFromKey, openWithKey, openWithSecret, sealToKey, sealWithKey, sealWithSecret } from "../src/seal.js";
import { generateSigningPair, signingPublicKey, signMessage, verifyMessage } from "../src/signatures.js";
import { hex, keyPairFrom, toHex } from "./support/keys.js";

describe("base64url", () => {
  it("agrees with Node for every length, and comes back as it was", () => {
    for (let length = 0; length < 70; length++) {
      const bytes = randomBytes(length);
      assert.equal(toBase64url(bytes), Buffer.from(bytes).toString("base64url"));
      assert.deepEqual(fromBase64url(toBase64url(bytes)), bytes);
    }
  });

  it("refuses padding, the other alphabet, spaces, impossible lengths and a second spelling of the same bytes", () => {
    for (const text of ["QQ==", "a+b/", "QU JD", "QUJDR", "QR", "QUK", "QUI\n"]) {
      assert.throws(() => fromBase64url(text), /not base64url/, JSON.stringify(text));
    }
    assert.deepEqual(fromBase64url("QQ"), utf8("A"));
  });

  it("overwrites arrays", () => {
    const secret = utf8("made-up");
    wipe(secret, undefined);
    assert.deepEqual([...secret], [0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("canonical JSON (RFC 8785)", () => {
  it("writes the RFC's examples", () => {
    const sample = JSON.parse(String.raw`{
      "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
      "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
      "literals": [null, true, false]
    }`) as unknown;
    assert.equal(
      canonicalJson(sample),
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
    );
    const keys = { "\u20ac": 1, "\r": 2, "\ufb33": 3, "1": 4, "\ud83d\ude00": 5, "\u0080": 6, "\u00f6": 7 };
    assert.deepEqual(Object.values(JSON.parse(canonicalJson(keys)) as Record<string, number>).length, 7);
    assert.equal(canonicalJson(keys), '{"\\r":2,"1":4,"\u0080":6,"\u00f6":7,"\u20ac":1,"\ud83d\ude00":5,"\ufb33":3}');
  });

  it("refuses what JSON has no form for, instead of leaving it out", () => {
    for (const value of [undefined, { a: undefined }, [undefined], NaN, Infinity, 1n, () => 1, new Date(), new Map(), "\ud83d", { "\ude00": 1 }]) {
      assert.throws(() => canonicalJson(value), TypeError);
    }
    // A hole in an array is read as undefined, so it is refused too.
    // eslint-disable-next-line no-sparse-arrays
    assert.throws(() => canonicalJson([1, , 2]), TypeError);
  });
});

describe("bound strings", () => {
  it("writes every row of the protocol's table", async () => {
    const destination = { kind: "http", origin: "https://airline.example" };
    const digest = await digestOf(destination);
    assert.equal(digest, Buffer.from(await crypto.subtle.digest("SHA-256", utf8('{"kind":"http","origin":"https://airline.example"}'))).toString("base64url"));
    const rows: Array<[Uint8Array, string]> = [
      [fieldBinding("vlt_8Q2F", 3, "password"), "vault.field.v1:vlt_8Q2F:3:password"],
      [itemKeyBinding("vlt_8Q2F", 2), "vault.item.v1:vlt_8Q2F:2"],
      [vaultKeyBinding("key_phone_1", 2), "vault.key.v1:key_phone_1:2"],
      [passkeyBinding(2), "vault.prf.v1:2"],
      [recoveryBinding(2), "vault.recovery.v1:2"],
      [releaseBinding("rel_51KD", "vlt_8Q2F", "password", digest), `vault.release.v1:rel_51KD:vlt_8Q2F:password:${digest}`],
      // The three this package adds.
      [saveBinding("vlt_8Q2F", "password", digest), `vault.save.v1:vlt_8Q2F:password:${digest}`],
      [signerBinding("key_pass_1", 2), "vault.signer.v1:key_pass_1:2"],
      [memberBinding("key_phone_1", 2, digest), `vault.member.v1:key_phone_1:2:${digest}`],
    ];
    for (const [bytes, text] of rows) assert.equal(fromUtf8(bytes), text);
  });

  it("refuses a colon in any part, an empty part and a version that is not a whole number from one", () => {
    assert.throws(() => fieldBinding("vlt_a:1", 1, "password"), /colon/);
    assert.throws(() => fieldBinding("vlt_a", 1, "pass:word"), /colon/);
    assert.throws(() => releaseBinding("rel_1", "vlt_1", "value", "a:b"), /colon/);
    assert.throws(() => vaultKeyBinding("key:1", 1), /colon/);
    assert.throws(() => fieldBinding("", 1, "password"), /missing/);
    for (const version of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => itemKeyBinding("vlt_a", version), /missing/);
  });
});

describe("HPKE (RFC 9180)", () => {
  // RFC 9180, appendix A.3.1: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, base mode, sequence number 0.
  const vector = {
    info: "4f6465206f6e2061204772656369616e2055726e",
    skEm: "4995788ef4b9d6132b249ce59a77281493eb39af373d236a1fe415cb0c2d7beb",
    pkEm: "04a92719c6195d5085104f469a8b9814d5838ff72b60501e2c4466e5e67b325ac98536d7b61a1af4b78e5b7f951c0900be863c403ce65c9bfcb9382657222d18c4",
    skRm: "f3ce7fdae57e1a310d87f1ebbde6f328be0a99cdbcadf4d6589cf29de4b8ffd2",
    pkRm: "04fe8c19ce0905191ebc298a9245792531f26f0cece2460639e8bc39cb7f706a826a779b4cf969b8a0e539c7f62fb3d30ad6aa8f80e30f1d128aafd68a2ce72ea0",
    pt: "4265617574792069732074727574682c20747275746820626561757479",
    aad: "436f756e742d30",
    ct: "5ad590bb8baa577f8619db35a36311226a896e7342a6d836d8b7bcd2f20b6c7f9076ac232e3ab2523f39513434",
  };

  it("seals and opens the RFC's P-256 vector", async () => {
    const ephemeral = await keyPairFrom(toBase64url(hex(vector.skEm)), toBase64url(hex(vector.pkEm)));
    const recipient = await keyPairFrom(toBase64url(hex(vector.skRm)), toBase64url(hex(vector.pkRm)));
    const options = { cipher: "AES-128-GCM", aad: hex(vector.aad) } as const;
    const sealed = await hpkeSeal(hex(vector.pkRm), hex(vector.info), hex(vector.pt), { ...options, ephemeral });
    assert.equal(toHex(sealed.enc), vector.pkEm);
    assert.equal(toHex(sealed.ct), vector.ct);
    const opened = await hpkeOpen({ privateKey: recipient.privateKey, publicKey: hex(vector.pkRm) }, hex(vector.info), sealed, options);
    assert.equal(fromUtf8(opened), "Beauty is truth, truth beauty");
  });

  const fixture = JSON.parse(readFileSync(new URL("./fixtures/hpke-cryptokit.json", import.meta.url), "utf8")) as {
    sealedByCryptoKit: Record<"recipientPrivate" | "recipientPublic" | "info" | "plaintext" | "enc" | "ct", string>;
    sealedByGloveVault: Record<
      "recipientPrivate" | "recipientPublic" | "ephemeralPrivate" | "ephemeralPublic" | "info" | "plaintext" | "enc" | "ct" | "openedByCryptoKitAs", string>;
  };

  it("opens what Apple's CryptoKit sealed with AES-256-GCM", async () => {
    const theirs = fixture.sealedByCryptoKit;
    const { privateKey } = await keyPairFrom(theirs.recipientPrivate, theirs.recipientPublic);
    const opened = await openFromKey({ privateKey, publicKey: theirs.recipientPublic }, utf8(theirs.info), theirs);
    assert.equal(fromUtf8(opened), theirs.plaintext);
  });

  it("seals what CryptoKit opened", async () => {
    const ours = fixture.sealedByGloveVault;
    assert.equal(ours.openedByCryptoKitAs, ours.plaintext);
    const ephemeral = await keyPairFrom(ours.ephemeralPrivate, ours.ephemeralPublic);
    const sealed = await hpkeSeal(fromBase64url(ours.recipientPublic), utf8(ours.info), utf8(ours.plaintext), { ephemeral });
    assert.equal(toBase64url(sealed.enc), ours.enc);
    assert.equal(toBase64url(sealed.ct), ours.ct);
  });

  it("opens nothing that was changed, sealed to another key or bound to something else", async () => {
    const keys = await generateKeyPair();
    const publicKey = toBase64url(await publicKeyBytes(keys.publicKey));
    const mine = { privateKey: keys.privateKey, publicKey };
    const sealed = await sealToKey(publicKey, utf8("a"), utf8("made-up"));
    assert.equal(fromUtf8(await openFromKey(mine, utf8("a"), sealed)), "made-up");

    await assert.rejects(openFromKey(mine, utf8("b"), sealed));
    const ct = fromBase64url(sealed.ct);
    ct[0]! ^= 1;
    await assert.rejects(openFromKey(mine, utf8("a"), { ...sealed, ct: toBase64url(ct) }));
    const other = await generateKeyPair();
    await assert.rejects(openFromKey({ privateKey: other.privateKey, publicKey: toBase64url(await publicKeyBytes(other.publicKey)) }, utf8("a"), sealed));
    // The same private key under a wrong public key: the public key is part of what is bound.
    await assert.rejects(openFromKey({ privateKey: keys.privateKey, publicKey: toBase64url(await publicKeyBytes(other.publicKey)) }, utf8("a"), sealed));
    await assert.rejects(sealToKey(toBase64url(concat(new Uint8Array([4]), randomBytes(64))), utf8("a"), utf8("x")), "a point that is not on the curve");
    await assert.rejects(sealToKey(toBase64url(new Uint8Array(33).fill(2)), utf8("a"), utf8("x")), /65 bytes/);
  });

  it("makes private keys that can't be taken out", async () => {
    await assert.rejects(crypto.subtle.exportKey("pkcs8", (await generateKeyPair()).privateKey));
  });
});

describe("seals with a key", () => {
  it("opens only with the same key and the same binding", async () => {
    const key = randomBytes(32);
    const sealed = await sealWithKey(key, fieldBinding("vlt_1", 1, "password"), utf8("made-up"));
    assert.equal(fromUtf8(await openWithKey(key, fieldBinding("vlt_1", 1, "password"), sealed)), "made-up");
    await assert.rejects(openWithKey(key, fieldBinding("vlt_2", 1, "password"), sealed), "another item");
    await assert.rejects(openWithKey(key, fieldBinding("vlt_1", 2, "password"), sealed), "another version");
    await assert.rejects(openWithKey(key, fieldBinding("vlt_1", 1, "totp"), sealed), "another field");
    await assert.rejects(openWithKey(randomBytes(32), fieldBinding("vlt_1", 1, "password"), sealed), "another key");
    await assert.rejects(openWithKey(key, fieldBinding("vlt_1", 1, "password"), { ...sealed, iv: toBase64url(randomBytes(12)) }));
    await assert.rejects(sealWithKey(randomBytes(16), utf8("a"), utf8("b")), /32 bytes/);
  });

  it("never uses the same nonce twice for the same value", async () => {
    const key = randomBytes(32);
    const [a, b] = [await sealWithKey(key, utf8("a"), utf8("v")), await sealWithKey(key, utf8("a"), utf8("v"))];
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.ct, b.ct);
  });

  it("works a key out with HKDF-SHA256 as Node does, and a different one for each binding", async () => {
    const { hkdfSync } = await import("node:crypto");
    const secret = randomBytes(32);
    assert.deepEqual(
      await deriveKey(secret, passkeyBinding(1)),
      new Uint8Array(hkdfSync("sha256", secret, new Uint8Array(0), "vault.prf.v1:1", 32)),
    );
    const sealed = await sealWithSecret(secret, passkeyBinding(1), utf8("vault key"));
    assert.equal(fromUtf8(await openWithSecret(secret, passkeyBinding(1), sealed)), "vault key");
    await assert.rejects(openWithSecret(secret, passkeyBinding(2), sealed));
    await assert.rejects(openWithSecret(secret, recoveryBinding(1), sealed));
    await assert.rejects(deriveKey(new Uint8Array(8), utf8("a")), /too short/);
  });
});

describe("signatures", () => {
  it("holds for the same message, kind and key only", async () => {
    const pair = await generateSigningPair();
    const publicKey = await signingPublicKey(pair.publicKey);
    const signature = await signMessage(pair.privateKey, "answer", { release: "rel_1", decision: "allow" });
    assert.equal(fromBase64url(signature).length, 64);
    assert.equal(await verifyMessage(publicKey, "answer", { decision: "allow", release: "rel_1" }, signature), true, "the order of keys does not matter");
    assert.equal(await verifyMessage(publicKey, "answer", { release: "rel_2", decision: "allow" }, signature), false);
    assert.equal(await verifyMessage(publicKey, "grant", { release: "rel_1", decision: "allow" }, signature), false);
    const other = await signingPublicKey((await generateSigningPair()).publicKey);
    assert.equal(await verifyMessage(other, "answer", { release: "rel_1", decision: "allow" }, signature), false);
    for (const broken of ["", "x", "not base64url!"]) {
      assert.equal(await verifyMessage(publicKey, "answer", { release: "rel_1", decision: "allow" }, broken), false);
      assert.equal(await verifyMessage(broken, "answer", { release: "rel_1", decision: "allow" }, signature), false);
    }
  });
});
