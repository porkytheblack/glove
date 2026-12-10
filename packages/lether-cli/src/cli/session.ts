/**
 * Opening a surface for a run: model, permissions, session choice and trust
 * from the command line, shared by headless runs, the terminal interface,
 * doctor and rewind.
 */
import { loadSettings, openSurface, type CallKind, type InteractionPolicy, type Mode, type ModelChoice, type SettingsInput, type Surface, type SurfaceOptions, type TrustStatus } from "lether";
import { UsageError, list, str, type Values } from "./args.js";
import { homeOf, type MainIo } from "./io.js";
import { resolveLeadModel, resolveNamedModel, type ModelSetup } from "./model.js";

export const MODES: ReadonlyArray<Mode> = ["plan", "default", "accept-edits", "auto"];
export const CALL_KINDS: ReadonlyArray<CallKind> = ["read", "edit", "shell", "internal", "external", "other"];

export function parseMode(value: string | undefined): Mode | undefined {
  if (value === undefined) return undefined;
  if (!(MODES as ReadonlyArray<string>).includes(value)) throw new UsageError(`--mode ${value}: use one of ${MODES.join(", ")}.`);
  return value as Mode;
}

export function parseKinds(value: string | undefined): CallKind[] {
  if (value === undefined) return [];
  const kinds = value.split(",").map((kind) => kind.trim()).filter(Boolean);
  const bad = kinds.filter((kind) => !(CALL_KINDS as ReadonlyArray<string>).includes(kind));
  if (bad.length) throw new UsageError(`--approve-kinds: ${bad.join(", ")} ${bad.length === 1 ? "is not a kind" : "are not kinds"}; use ${CALL_KINDS.join(", ")}.`);
  return kinds as CallKind[];
}

/** The most model calls one turn may make: a whole number from 1 to 1000. */
export const MAX_TURNS_LIMIT = 1000;

export function parseMaxTurns(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < 1 || Number(trimmed) > MAX_TURNS_LIMIT) {
    throw new UsageError(`--max-turns ${value}: give a whole number from 1 to ${MAX_TURNS_LIMIT}.`);
  }
  return Number(trimmed);
}

/** The largest `--max-output-tokens` accepted: well above any model's output cap today, low enough to catch a typo. */
export const MAX_OUTPUT_TOKENS_LIMIT = 1_000_000;

export function parseMaxOutputTokens(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < 1 || Number(trimmed) > MAX_OUTPUT_TOKENS_LIMIT) {
    throw new UsageError(`--max-output-tokens ${value}: give a whole number from 1 to ${MAX_OUTPUT_TOKENS_LIMIT}.`);
  }
  return Number(trimmed);
}

/**
 * `--vision` or `--no-vision`: whether the lead model takes images. Undefined
 * when neither is given, so the settings' `vision` decides (default off).
 */
export function parseVision(values: Values): boolean | undefined {
  if (values.vision && values["no-vision"]) throw new UsageError("Give --vision or --no-vision, not both.");
  if (values.vision) return true;
  if (values["no-vision"]) return false;
  return undefined;
}

/** Command-line settings, the nearest level: `--mode`, `--allow`, `--deny`. */
export function flagSettings(values: Values): SettingsInput | undefined {
  const mode = parseMode(str(values.mode));
  const allow = list(values.allow).map((rule) => rule.trim()).filter(Boolean);
  const deny = list(values.deny).map((rule) => rule.trim()).filter(Boolean);
  for (const rule of [...allow, ...deny]) {
    if (!/^[^()\s]+\s*(\(.*\))?$/s.test(rule)) throw new UsageError(`${JSON.stringify(rule)} is not a rule. A rule is Tool or Tool(specifier), e.g. "shell(npm test)" or "edit(src/**)".`);
  }
  if (!mode && !allow.length && !deny.length) return undefined;
  return {
    ...(mode ? { mode } : {}),
    ...(allow.length || deny.length ? { permissions: { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) } } : {}),
  };
}

export function sessionChoice(values: Values): "new" | "latest" | (string & {}) {
  const resume = str(values.resume);
  if (resume !== undefined && values.continue) throw new UsageError("Give --continue or --resume <id>, not both.");
  if (resume !== undefined) {
    if (!resume.trim()) throw new UsageError("--resume needs a session id (see: lether sessions).");
    return resume.trim();
  }
  return values.continue ? "latest" : "new";
}

/** The lead model for this run, or why there is none. */
export function chooseModel(io: MainIo, root: string, values: Values, flags: SettingsInput | undefined): { ok: true; setup: ModelSetup } | { ok: false; error: string } {
  const managedPath = io.env.LETHER_MANAGED_SETTINGS;
  const settings = loadSettings({ root, home: homeOf(io), ...(managedPath ? { managedPath } : {}), ...(flags ? { flags } : {}) });
  const maxTokens = parseMaxOutputTokens(str(values["max-output-tokens"])) ?? settings.settings.maxOutputTokens;
  // An injected adapter was built by the caller, so only Lether is told its limit.
  if (io.model) return { ok: true, setup: { model: io.model, label: io.modelLabel ?? "custom", from: "injected", ...(maxTokens !== undefined ? { outputLimit: maxTokens } : {}) } };
  const lead = settings.settings.models.lead;
  return resolveLeadModel({
    ...(str(values.provider) ? { provider: str(values.provider)! } : {}),
    ...(str(values.model) ? { model: str(values.model)! } : {}),
    env: io.env,
    ...(lead ? { settingsLead: lead } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  });
}

/** Models for settings roles, built with the lead's output cap so that one `outputLimit` holds for every thread. */
export function roleResolver(io: MainIo, maxTokens?: number): (name: string) => ModelChoice | undefined {
  if (io.resolveModel) return io.resolveModel;
  return (name) => {
    const resolved = resolveNamedModel(name, io.env, maxTokens);
    return resolved.ok ? resolved.adapter : undefined;
  };
}

/** One line for stderr: what an untrusted project had withheld, and how to trust it. */
export function trustNote(status: TrustStatus): string {
  const counts = new Map<string, number>();
  const names: Record<string, string> = {
    "hook-command": "hook command", "hook-module": "hook module", "mcp-server": "MCP server", "tool-file": "tool file",
    plugin: "plugin", permission: "allow rule", mode: "mode", env: "env value",
  };
  for (const item of status.items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => `${count} ${names[kind] ?? kind}${count === 1 ? "" : "s"}`);
  const what = status.state === "changed" ? "changed since it was trusted" : "is not trusted";
  return `lether: this project ${what}; withheld: ${parts.join(", ") || "nothing"}. Run "lether trust" to see them, "lether trust grant" to trust it, or pass --trust for this run.`;
}

/**
 * Close a surface so that nothing can wait on a person while it closes: the
 * broker is closed first, so an approval a child thread asks for during
 * dispose is denied at once instead of holding dispose up (`surface.close`
 * only cancels what is already open).
 */
export async function closeSurface(surface: Surface, reason: string): Promise<void> {
  surface.interactions.close(reason);
  await surface.close(reason);
}

export interface OpenRunOptions {
  root: string;
  model: ModelSetup;
  values: Values;
  flags: SettingsInput | undefined;
  policy?: InteractionPolicy;
  /** Called with the trust status when the project is untrusted or changed; resolves whether to trust it now. */
  onTrust?: (status: TrustStatus) => Promise<boolean>;
  persist?: boolean;
  session?: SurfaceOptions["session"];
}

export async function openRunSurface(io: MainIo, options: OpenRunOptions): Promise<Surface> {
  const { values } = options;
  const persist = options.persist ?? !values["no-persist"];
  const maxTurns = parseMaxTurns(str(values["max-turns"]));
  const vision = parseVision(values);
  return openSurface({
    root: options.root,
    home: homeOf(io),
    env: io.env,
    model: options.model.model,
    resolveModel: roleResolver(io, options.model.outputLimit),
    ...(options.model.outputLimit !== undefined ? { outputLimit: options.model.outputLimit } : {}),
    ...(options.flags ? { flags: options.flags } : {}),
    ...(persist ? { session: options.session ?? sessionChoice(values) } : { persist: false }),
    trust: values.trust ? "trusted" : "prompt",
    ...(options.onTrust ? { onTrust: (status: TrustStatus) => options.onTrust!(status) } : {}),
    ...(values["no-semantic"] ? { semantic: false } : {}),
    ...(values["no-watch"] ? { watch: false } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(options.policy ? { interactions: { policy: options.policy } } : {}),
  });
}
