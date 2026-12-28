import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fromUtf8, randomBytes, utf8 } from "../src/bytes.js";
import { newRecoveryCode, pairingCode, readRecoveryCode } from "../src/recovery.js";
import { algorithmOf, newSigningKey, publicKeyOf, signWith } from "../src/signing-items.js";
import { readTotpSeed, totpCode, type TotpHash } from "../src/totp.js";
import { createDeviceKey, createVaultKeys } from "../src/unlock.js";

describe("one-time codes (RFC 6238)", () => {
  // Appendix B: eight digits, with a seed as long as each hash.
  const seed = (length: number) => utf8("1234567890".repeat(7).slice(0, length));
  const vectors: Array<[number, string, string, string]> = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];

  it("gives the RFC's codes for every hash", async () => {
    const hashes: Array<[TotpHash, number]> = [["SHA-1", 20], ["SHA-256", 32], ["SHA-512", 64]];
    for (const [seconds, ...codes] of vectors) {
      for (const [index, [hash, length]] of hashes.entries()) {
        const code = await totpCode({ secret: seed(length), hash, digits: 8, period: 30 }, new Date(seconds * 1000));
        assert.equal(fromUtf8(code), codes[index], `${hash} at ${seconds}`);
      }
    }
  });

  // The RFC's example seed, "12345678901234567890", in base32.
  const SEED = ["GEZD", "GNBV", "GY3T", "QOJQ"].join("");

  it("reads a seed the ways sites give it out", async () => {
    const at = new Date(59_000);
    const plain = readTotpSeed(utf8(`${SEED}${SEED}`.replace(/(.{4})/g, "$1 ").trim()));
    assert.equal(fromUtf8(await totpCode(plain, at)), "287082");
    const address = readTotpSeed(utf8(`otpauth://totp/Airline:jo@example.com?secret=${SEED.toLowerCase().repeat(2)}&issuer=Airline&algorithm=SHA1&digits=8&period=30`));
    assert.equal(fromUtf8(await totpCode(address, at)), "94287082");
    assert.deepEqual(plain.secret, utf8("12345678901234567890"));
  });

  it("refuses what is not a seed, without repeating it", () => {
    for (const typed of ["", "123456", "not a seed!", `otpauth://hotp/x?secret=${SEED}`, "otpauth://totp/x", `otpauth://totp/x?secret=${SEED}&digits=20`, `otpauth://totp/x?secret=${SEED}&period=0`, `${SEED.slice(0, -1)}1`]) {
      assert.throws(() => readTotpSeed(utf8(typed)), (error: Error & { code?: string }) => error.code === "bad_item" && (typed === "" || !error.message.includes(typed)), typed);
    }
  });
});

describe("the recovery code", () => {
  it("is 160 random bits that come back however they are typed", async () => {
    const code = await newRecoveryCode();
    assert.match(code, /^(?:[0-9A-HJKMNP-TV-Z]{4}-){8}[0-9A-HJKMNP-TV-Z]{4}$/);
    const bits = await readRecoveryCode(code);
    assert.equal(bits.length, 20);
    const sloppy = ` ${code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l")} `;
    assert.deepEqual(await readRecoveryCode(sloppy), bits);
    assert.notEqual(await newRecoveryCode(), code);
  });

  it("catches a mistyped letter, two swapped letters and a missing one", async () => {
    const letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    const code = (await newRecoveryCode()).replace(/-/g, "");
    let tried = 0;
    for (let at = 0; at < code.length; at++) {
      const other = letters[(letters.indexOf(code[at]!) + 7) % 32]!;
      await assert.rejects(readRecoveryCode(code.slice(0, at) + other + code.slice(at + 1)), { code: "wrong_code" });
      await assert.rejects(readRecoveryCode(code.slice(0, at) + code.slice(at + 1)), { code: "wrong_code" });
      if (at + 1 < code.length && code[at] !== code[at + 1]) {
        await assert.rejects(readRecoveryCode(code.slice(0, at) + code[at + 1]! + code[at]! + code.slice(at + 2)), { code: "wrong_code" });
        tried++;
      }
    }
    assert.ok(tried > 20);
    await assert.rejects(readRecoveryCode("U".repeat(36)), { code: "wrong_code" });
  });
});

describe("the code two screens compare", () => {
  it("is the same on both and another for any other key", async () => {
    const [phone, laptop, stranger] = [await createDeviceKey("Phone"), await createDeviceKey("Laptop"), await createDeviceKey("Stranger")];
    const code = await pairingCode(phone, laptop);
    assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.equal(await pairingCode(laptop, phone), code);
    // Whichever part of the new device's card somebody swaps on the way, the screens differ.
    for (const part of ["id", "public_key", "signing_key"] as const) assert.notEqual(await pairingCode(phone, { ...laptop, [part]: stranger[part] }), code, part);
    await assert.rejects(pairingCode(phone, laptop.public_key as never), { code: "bad_keyholder" });
    await assert.rejects(pairingCode(phone, { ...laptop, signing_key: undefined as never }), { code: "bad_keyholder" });
  });

  it("works for a page that was opened with a passkey, which has only a key to sign with", async () => {
    const phone = await createDeviceKey("Phone");
    const { keyholders: [passkey] } = await createVaultKeys("jo", [{ passkey: { name: "Passkey", prf: randomBytes(32) } }, { recovery: await newRecoveryCode() }]);
    assert.equal(passkey!.public_key, null);
    const code = await pairingCode(passkey!, phone);
    assert.equal(await pairingCode(phone, passkey!), code);
    assert.notEqual(await pairingCode({ ...passkey!, signing_key: phone.signing_key }, phone), code);
  });
});

describe("keys that sign", () => {
  it("makes signatures that others can check, with both algorithms", async () => {
    for (const algorithm of ["Ed25519", "ES256"] as const) {
      const { privateKey, publicKey } = await newSigningKey(algorithm);
      assert.equal(algorithmOf(publicKey), algorithm);
      assert.equal(await publicKeyOf(privateKey), publicKey);
      const signature = await signWith(privateKey, utf8("data"));
      const name = algorithm === "ES256" ? { name: "ECDSA", namedCurve: "P-256" } : { name: "Ed25519" };
      const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), name, false, ["verify"]);
      const how = algorithm === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" };
      assert.equal(await crypto.subtle.verify(how, key, signature, utf8("data")), true);
      assert.equal(await crypto.subtle.verify(how, key, signature, utf8("other")), false);
    }
    await assert.rejects(publicKeyOf(utf8("not a key")), { code: "bad_item" });
  });
});
