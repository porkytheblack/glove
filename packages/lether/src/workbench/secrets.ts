/**
 * Redaction of credentials from text a tool returns.
 *
 * Every pattern is anchored on a vendor prefix or a fixed structure (a key
 * block, a header name, `scheme://user:password@`), never on "a long random
 * string", because commit hashes, integrity digests and UUIDs fill ordinary
 * output and must pass through unchanged. Each pattern has a cheap literal
 * gate so a large output that contains none of them costs a few `includes`.
 */

interface SecretPattern {
  label: string;
  /** A substring every match contains; the regex is skipped when it is absent. */
  gate: string | RegExp;
  regex: RegExp;
  /** Replace only part of the match (keep a header name or a user name visible). */
  replace?: (match: string, ...groups: string[]) => string;
}

const marker = (label: string) => `[REDACTED:${label}]`;

const PATTERNS: ReadonlyArray<SecretPattern> = [
  {
    label: "private-key",
    gate: "PRIVATE KEY",
    // Without an END line (output cut short) everything after BEGIN goes: a partial key is still a key.
    regex: /-----BEGIN ([A-Z0-9 ]{0,40})PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END \1PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
  { label: "aws-access-key-id", gate: /A[KSBC][IC]A/, regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  {
    label: "aws-secret-access-key",
    gate: /secret_?access_?key/i,
    regex: /(aws_?secret_?access_?key["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/gi,
    replace: (_match, prefix) => `${prefix}${marker("aws-secret-access-key")}`,
  },
  { label: "github-token", gate: "gh", regex: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { label: "github-token", gate: "github_pat_", regex: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { label: "gitlab-token", gate: "glpat-", regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { label: "slack-token", gate: "xox", regex: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { label: "slack-webhook", gate: "hooks.slack.com", regex: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/]+/g },
  { label: "stripe-key", gate: /[sr]k_(?:live|test)_/, regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { label: "google-api-key", gate: "AIza", regex: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g },
  { label: "anthropic-key", gate: "sk-ant-", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { label: "openai-key", gate: "sk-", regex: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g },
  { label: "npm-token", gate: "npm_", regex: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { label: "pypi-token", gate: "pypi-", regex: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}/g },
  { label: "sendgrid-key", gate: "SG.", regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { label: "jwt", gate: "eyJ", regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  {
    label: "authorization",
    gate: /authorization|bearer/i,
    regex: /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,}|(\bbearer\s+)[A-Za-z0-9._~+/-]{20,}=*/gi,
    replace: (_match, header, bearer) => `${header ?? bearer}${marker("authorization")}`,
  },
  {
    label: "url-password",
    gate: "://",
    // Only the password goes; the scheme, user and host stay readable.
    regex: /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"`<>]{1,200}:)([^\s@/'"`<>]{1,200})@/gi,
    replace: (_match, prefix) => `${prefix}${marker("password")}@`,
  },
  {
    label: "assigned-secret",
    gate: /SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY/,
    // Environment style only (UPPER_NAME=value, no spaces), and the value must mix letters and digits,
    // so `API_KEY=process.env.API_KEY` in code is left alone.
    regex: /\b([A-Z][A-Z0-9_]{0,60}(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]{0,30}=)(["']?)(?=[A-Za-z0-9_\-+/=.]{0,200}\d)(?=[A-Za-z0-9_\-+/=.]{0,200}[A-Za-z])([A-Za-z0-9_\-+/=.]{8,200})\2/g,
    replace: (_match, name, quote) => `${name}${quote}${marker("secret")}${quote}`,
  },
];

function gateOpen(text: string, gate: string | RegExp): boolean {
  return typeof gate === "string" ? text.includes(gate) : gate.test(text);
}

/** Replace strings that match well-known credential formats with `[REDACTED:<kind>]`. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const pattern of PATTERNS) {
    if (!gateOpen(out, pattern.gate)) continue;
    pattern.regex.lastIndex = 0;
    out = out.replace(pattern.regex, (...args: unknown[]) => {
      const match = args[0] as string;
      if (!pattern.replace) return marker(pattern.label);
      const groups = args.slice(1, -2).map((group) => (group === undefined ? undefined : String(group))) as string[];
      return pattern.replace(match, ...groups);
    });
  }
  return out;
}

/** True when the text contains something `redactSecrets` would replace. */
export function containsSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}

/** Environment variable names whose value is a credential by convention. */
export function isSecretName(name: string): boolean {
  return /SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH/i.test(name);
}

/** Name parts that mark an environment variable as a credential, for masking its value. */
const CREDENTIAL_PART = /^(?:[A-Z0-9]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)|PASS|AUTH)$/;

/**
 * Whether an environment variable's value should be masked wherever it shows
 * up: a name part such as KEY, APIKEY, GITHUB_TOKEN, CLIENT_SECRET, PASSWORD,
 * CREDENTIALS or AUTH. Parts are matched whole, so KEYBOARD_LAYOUT and
 * GIT_AUTHOR_NAME are not credentials.
 */
export function isCredentialEnvName(name: string): boolean {
  return name.toUpperCase().split(/[^A-Z0-9]+/).some((part) => CREDENTIAL_PART.test(part));
}

/**
 * Whether a value is worth masking: at least 8 characters, and either 16 or
 * more or not a plain word, so `password`, `changeme` or `true` in a
 * credential-named variable do not blank out every mention of the word.
 */
export function isMaskableValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 8) return false;
  return trimmed.length >= 16 || !/^[A-Za-z]+$/.test(trimmed);
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Masks the values of credential-named environment variables in text, as
 * `[REDACTED:$NAME]`. The environment is read on each call (a shell session
 * can export new ones) and the pattern rebuilt only when it changed. One
 * pass of one alternation over the text: linear in its length.
 */
export class EnvSecrets {
  private signature = "";
  private pattern: RegExp | undefined;
  private names = new Map<string, string>();

  constructor(private readonly environment: () => NodeJS.ProcessEnv) {}

  private refresh(): void {
    const found = new Map<string, string>();
    for (const [name, value] of Object.entries(this.environment())) {
      if (value === undefined || !isCredentialEnvName(name) || !isMaskableValue(value)) continue;
      const trimmed = value.trim();
      if (!found.has(trimmed)) found.set(trimmed, name);
    }
    const signature = [...found].map(([value, name]) => `${name}\u0000${value}`).sort().join("\u0001");
    if (signature === this.signature) return;
    this.signature = signature;
    this.names = found;
    // Longest first, so a value that contains another is replaced whole.
    const values = [...found.keys()].sort((a, b) => b.length - a.length);
    this.pattern = values.length ? new RegExp(values.map(escapeRegex).join("|"), "g") : undefined;
  }

  mask(text: string): string {
    if (!text) return text;
    this.refresh();
    if (!this.pattern) return text;
    this.pattern.lastIndex = 0;
    return text.replace(this.pattern, (value) => `[REDACTED:$${this.names.get(value) ?? "secret"}]`);
  }
}
