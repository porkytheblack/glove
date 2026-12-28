// A certificate for a test's own https server, made on the spot so that no
// private key has to be kept in the repository. X.509 v3, ECDSA P-256.

import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";

const der = (tag: number, ...parts: ReadonlyArray<Uint8Array>): Buffer => {
  const content = Buffer.concat(parts);
  const length = content.length < 0x80 ? [content.length] : content.length < 0x100 ? [0x81, content.length] : [0x82, content.length >> 8, content.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
};
const sequence = (...parts: ReadonlyArray<Uint8Array>) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
const text = (tag: number, value: string) => der(tag, Buffer.from(value, "latin1"));
const time = (date: Date) => text(0x17, `${date.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`);
const pem = (name: string, bytes: Uint8Array) => `-----BEGIN ${name}-----\n${Buffer.from(bytes).toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END ${name}-----\n`;

export function selfSigned(...hosts: ReadonlyArray<string>): { readonly key: string; readonly cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecdsaWithSha256 = sequence(oid("2a8648ce3d040302"));
  const name = sequence(der(0x31, sequence(oid("550403"), text(0x0c, "glove-vault test"))));
  const day = 24 * 60 * 60 * 1000;
  const extension = (id: string, value: Uint8Array) => sequence(oid(id), der(0x04, value));
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsaWithSha256, name,
    sequence(time(new Date(Date.now() - day)), time(new Date(Date.now() + day))),
    name, publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(
      extension("551d13", sequence(der(0x01, Buffer.from([0xff])))),
      extension("551d11", sequence(...hosts.map((host) => /^\d+(\.\d+){3}$/.test(host) ? der(0x87, Buffer.from(host.split(".").map(Number))) : text(0x82, host)))),
    )),
  );
  const signature = createSign("sha256").update(body).sign(privateKey);
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: pem("CERTIFICATE", sequence(body, ecdsaWithSha256, der(0x03, Buffer.from([0]), signature))),
  };
}
