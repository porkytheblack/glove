// Checks this package's HPKE against Apple's CryptoKit, both ways, and prints
// the result as the fixture hpke-cryptokit.json. How to run it is in hpke-ours.ts.

import CryptoKit
import Foundation

struct Ours: Codable {
  let recipientPrivate, recipientPublic, ephemeralPrivate, ephemeralPublic: String
  let info, plaintext, enc, ct: String
  var openedByCryptoKitAs: String?
}

struct Theirs: Codable {
  let recipientPrivate, recipientPublic, info, plaintext, enc, ct: String
}

struct Fixture: Codable {
  let note: String
  let sealedByGloveVault: Ours
  let sealedByCryptoKit: Theirs
}

func bytes(_ text: String) -> Data {
  var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  while base64.count % 4 != 0 { base64 += "=" }
  return Data(base64Encoded: base64)!
}

func text(_ bytes: Data) -> String {
  bytes.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256

var ours = try JSONDecoder().decode(Ours.self, from: FileHandle.standardInput.readDataToEndOfFile())
let ourKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: bytes(ours.recipientPrivate))
var recipient = try HPKE.Recipient(
  privateKey: ourKey, ciphersuite: suite, info: Data(ours.info.utf8), encapsulatedKey: bytes(ours.enc))
ours.openedByCryptoKitAs = String(decoding: try recipient.open(bytes(ours.ct)), as: UTF8.self)

let theirKey = P256.KeyAgreement.PrivateKey()
let info = "vault.key.v1:key_phone_1:1"
let plaintext = "made-up secret, sealed by CryptoKit ✓"
var sender = try HPKE.Sender(recipientKey: theirKey.publicKey, ciphersuite: suite, info: Data(info.utf8))
let ct = try sender.seal(Data(plaintext.utf8))

let fixture = Fixture(
  note: "Made by hpke-ours.ts and hpke-cryptokit.swift. The keys are for this test only.",
  sealedByGloveVault: ours,
  sealedByCryptoKit: Theirs(
    recipientPrivate: text(theirKey.rawRepresentation), recipientPublic: text(theirKey.publicKey.x963Representation),
    info: info, plaintext: plaintext, enc: text(sender.encapsulatedKey), ct: text(ct)))

let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
print(String(decoding: try encoder.encode(fixture), as: UTF8.self))
