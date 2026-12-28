// The first half of hpke-cryptokit.json: a message this package seals, for
// Apple's CryptoKit to open. How to make the fixture again, on a Mac, from
// this folder:
//
//   swiftc -o /tmp/hpke-cryptokit hpke-cryptokit.swift
//   node --import tsx hpke-ours.ts | /tmp/hpke-cryptokit > hpke-cryptokit.json
//
// Every key in it is made for the fixture and used nowhere else.

import { toBase64url, utf8 } from "../../src/bytes.js";
import { generateKeyPair, hpkeSeal, publicKeyBytes } from "../../src/hpke.js";

const recipient = await generateKeyPair(true);
const ephemeral = await generateKeyPair(true);
const info = "vault.release.v1:rel_51KD:vlt_8Q2F:password:nHQ7dGVzdC1kaWdlc3Q";
const plaintext = "made-up secret, sealed by glove-vault ✓";
const { enc, ct } = await hpkeSeal(await publicKeyBytes(recipient.publicKey), utf8(info), utf8(plaintext), { ephemeral });

console.log(JSON.stringify({
  recipientPrivate: (await crypto.subtle.exportKey("jwk", recipient.privateKey)).d,
  recipientPublic: toBase64url(await publicKeyBytes(recipient.publicKey)),
  ephemeralPrivate: (await crypto.subtle.exportKey("jwk", ephemeral.privateKey)).d,
  ephemeralPublic: toBase64url(await publicKeyBytes(ephemeral.publicKey)),
  info, plaintext, enc: toBase64url(enc), ct: toBase64url(ct),
}));
