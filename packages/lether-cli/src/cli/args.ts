/** Command-line parsing on `node:util` `parseArgs`: global options, then a subcommand's own. */
import { parseArgs, type ParseArgsConfig } from "node:util";

type Options = NonNullable<ParseArgsConfig["options"]>;

/** Options every form of the command accepts. */
export const GLOBAL_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  cwd: { type: "string" },
  json: { type: "boolean" },
} as const satisfies Options;

/** Options of a run: headless or the terminal interface. */
export const RUN_OPTIONS = {
  print: { type: "boolean", short: "p" },
  "output-format": { type: "string" },
  mode: { type: "string" },
  allow: { type: "string", multiple: true },
  deny: { type: "string", multiple: true },
  "approve-kinds": { type: "string" },
  continue: { type: "boolean", short: "c" },
  resume: { type: "string", short: "r" },
  "no-persist": { type: "boolean" },
  trust: { type: "boolean" },
  "no-semantic": { type: "boolean" },
  "no-watch": { type: "boolean" },
  provider: { type: "string" },
  model: { type: "string" },
  quiet: { type: "boolean", short: "q" },
  "max-turns": { type: "string" },
  "max-output-tokens": { type: "string" },
  vision: { type: "boolean" },
  "no-vision": { type: "boolean" },
} as const satisfies Options;

export const SUBCOMMANDS = ["sessions", "trust", "doctor", "plugin", "mcp", "rewind", "acp", "help"] as const;
export type Subcommand = (typeof SUBCOMMANDS)[number];

/** Each subcommand's own options, besides the global ones. */
export const SUBCOMMAND_OPTIONS: Record<Subcommand, Options> = {
  sessions: { all: { type: "boolean" }, limit: { type: "string" } },
  trust: {},
  doctor: { provider: { type: "string" }, model: { type: "string" }, "no-semantic": { type: "boolean" } },
  plugin: { force: { type: "boolean" }, "no-enable": { type: "boolean" }, ref: { type: "string" }, marketplace: { type: "string" } },
  mcp: { timeout: { type: "string" }, "no-browser": { type: "boolean" }, port: { type: "string" } },
  rewind: { list: { type: "boolean" }, to: { type: "string" }, session: { type: "string" }, "dry-run": { type: "boolean" } },
  acp: { "max-turns": { type: "string" }, "max-output-tokens": { type: "string" }, vision: { type: "boolean" }, "no-vision": { type: "boolean" } },
  help: {},
};

export class UsageError extends Error {
  override readonly name = "UsageError";
  constructor(message: string, readonly topic?: Subcommand) {
    super(message);
  }
}

export type Values = Record<string, string | boolean | string[] | undefined>;

export interface Parsed {
  subcommand?: Subcommand;
  values: Values;
  positionals: string[];
}

function strictParse(args: string[], options: Options, topic?: Subcommand): { values: Values; positionals: string[] } {
  try {
    const parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
    return { values: parsed.values as Values, positionals: parsed.positionals };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message.replace(/^TypeError \[[A-Z_]+\]: /, "") : String(cause);
    throw new UsageError(message, topic);
  }
}

/**
 * The first positional decides: a subcommand name (unless `-p` was given,
 * when every positional is the prompt), else the prompt.
 */
export function parseCommandLine(argv: ReadonlyArray<string>): Parsed {
  const args = [...argv];
  const loose = parseArgs({ args, options: { ...GLOBAL_OPTIONS, ...RUN_OPTIONS }, allowPositionals: true, strict: false, tokens: true });
  const first = loose.tokens?.find((token) => token.kind === "positional");
  const printing = loose.values.print === true;
  if (!printing && first && first.kind === "positional" && (SUBCOMMANDS as ReadonlyArray<string>).includes(first.value)) {
    const subcommand = first.value as Subcommand;
    const rest = args.filter((_, index) => index !== first.index);
    const { values, positionals } = strictParse(rest, { ...GLOBAL_OPTIONS, ...SUBCOMMAND_OPTIONS[subcommand] }, subcommand);
    return { subcommand, values, positionals };
  }
  return strictParse(args, { ...GLOBAL_OPTIONS, ...RUN_OPTIONS });
}

export function list(value: Values[string]): string[] {
  if (Array.isArray(value)) return value;
  return typeof value === "string" ? [value] : [];
}

export function str(value: Values[string]): string | undefined {
  return typeof value === "string" ? value : undefined;
}
