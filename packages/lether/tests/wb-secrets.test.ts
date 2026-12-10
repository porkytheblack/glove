import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { containsSecret, redactSecrets } from "../src/workbench/index.js";

// Built from parts so the test file itself does not trip secret scanners.
const join = (...parts: string[]) => parts.join("");
const alnum = (length: number, seed: string) => createHash("sha512").update(seed).digest("base64").replace(/[^A-Za-z0-9]/g, "").repeat(4).slice(0, length);

const SECRETS: Array<[string, string]> = [
  ["aws-access-key-id", join("AKIA", "IOSFODNN7EXAMPLE")],
  ["github-token", join("ghp_", alnum(36, "gh"))],
  ["github-token", join("github_pat_", alnum(22, "a"), "_", alnum(59, "b"))],
  ["gitlab-token", join("glpat-", alnum(20, "gl"))],
  ["slack-token", join("xoxb-", "1234567890-", alnum(24, "sl"))],
  ["stripe-key", join("sk_live_", alnum(24, "st"))],
  ["google-api-key", join("AIza", alnum(35, "go"))],
  ["anthropic-key", join("sk-ant-api03-", alnum(80, "an"))],
  ["openai-key", join("sk-proj-", alnum(48, "op"))],
  ["npm-token", join("npm_", alnum(36, "np"))],
  ["jwt", join("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", alnum(43, "jw"))],
];

test("well-known credential formats are replaced with a labelled marker", () => {
  for (const [label, secret] of SECRETS) {
    const text = `before ${secret} after`;
    const out = redactSecrets(text);
    assert.equal(out, `before [REDACTED:${label}] after`, `${label}: ${out}`);
  }
});

test("structured secrets keep their surroundings readable", () => {
  const key = join("-----BEGIN ", "RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA", alnum(64, "k"), "\n-----END ", "RSA PRIVATE KEY-----");
  assert.equal(redactSecrets(`x\n${key}\ny`), "x\n[REDACTED:private-key]\ny");
  assert.equal(redactSecrets(join("-----BEGIN ", "OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk")), "[REDACTED:private-key]", "a key cut short is still removed");
  assert.equal(redactSecrets("curl -H 'Authorization: Bearer abcdef0123456789abcdef'"), "curl -H 'Authorization: Bearer [REDACTED:authorization]'");
  assert.equal(redactSecrets("DATABASE_URL=postgres://app:s3cr3t-pw@db.internal:5432/app"), "DATABASE_URL=postgres://app:[REDACTED:password]@db.internal:5432/app");
  assert.equal(redactSecrets("mongodb+srv://user:p4ss@cluster0.example.net/db"), "mongodb+srv://user:[REDACTED:password]@cluster0.example.net/db");
  assert.equal(redactSecrets(`aws_secret_access_key = ${alnum(40, "aws")}`), "aws_secret_access_key = [REDACTED:aws-secret-access-key]");
  assert.equal(redactSecrets("export API_TOKEN=abc123def456"), "export API_TOKEN=[REDACTED:secret]");
  assert.equal(redactSecrets("STRIPE_SECRET=\"x9y8z7w6v5\""), "STRIPE_SECRET=\"[REDACTED:secret]\"");
});

test("ordinary code, hashes and identifiers are left alone", () => {
  const samples = [
    createHash("sha1").update("a").digest("hex"),
    createHash("sha256").update("b").digest("hex"),
    randomUUID(),
    `"integrity": "sha512-${randomBytes(64).toString("base64")}"`,
    "commit 3f2a91c4d5e6f708192a3b4c5d6e7f8091a2b3c4",
    "const token = await getToken(); const password = form.password;",
    "API_KEY=process.env.API_KEY",
    "const API_KEY = process.env.API_KEY;",
    "if (task.status === \"done\") skip(); // sk-ip",
    "https://github.com/porkytheblack/glove/blob/main/README.md",
    "http://localhost:3000/api?x=1",
    "Authorization: Bearer ${token}",
    "PASSWORD_MIN_LENGTH=12",
    "ghp_short",
    "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
    "eyJ is how a JWT starts",
    "user@example.com wrote: see https://user@host/path",
  ];
  for (const sample of samples) {
    assert.equal(redactSecrets(sample), sample, sample);
    assert.equal(containsSecret(sample), false);
  }
});

test("redaction is fast on a large output with and without secrets", () => {
  const line = "  at Object.<anonymous> (/repo/src/module.ts:120:15) sha 3f2a91c4d5e6f708192a3b4c5d6e7f8091a2b3c4 ok\n";
  const clean = line.repeat(Math.ceil(5_000_000 / line.length));
  let started = performance.now();
  assert.equal(redactSecrets(clean), clean);
  const cleanMs = performance.now() - started;
  const dirty = `${clean.slice(0, 2_500_000)}\n${SECRETS.map(([, secret]) => secret).join("\n")}\n${clean.slice(2_500_000)}`;
  started = performance.now();
  const out = redactSecrets(dirty);
  const dirtyMs = performance.now() - started;
  assert.equal(out.match(/\[REDACTED:/g)?.length, SECRETS.length);
  // Generous: the machine is shared. On an idle one each takes tens of milliseconds.
  assert.ok(cleanMs < 3000, `clean 5 MB took ${cleanMs} ms`);
  assert.ok(dirtyMs < 5000, `dirty 5 MB took ${dirtyMs} ms`);
});
