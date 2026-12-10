/**
 * Which model a run uses. Nothing is chosen unless someone named it: a flag,
 * an environment variable, or a `models` entry in settings. A provider's
 * default model is used only when its provider was named, and is announced.
 */
import { createAdapter, providers, type ModelAdapter, type ProviderDef } from "glove-core";
import type { ModelChoice } from "lether";

export interface ModelSetup {
  model: ModelChoice;
  /** "openrouter/deepseek/deepseek-v4.1-flash", or what the caller called an injected model. */
  label: string;
  /** Where the choice came from, for doctor. */
  from: "injected" | "flags" | "environment" | "settings";
  /** A note for stderr: a default that was filled in. */
  note?: string;
  /** `--max-output-tokens` or `maxOutputTokens` in settings: the adapters' `maxTokens`, and Lether's `outputLimit`. */
  outputLimit?: number;
}

export type ModelResolution = { ok: true; setup: ModelSetup } | { ok: false; error: string };

export interface ModelInputs {
  provider?: string;
  model?: string;
  env: Record<string, string | undefined>;
  /** `models.lead` from settings, if any. */
  settingsLead?: string;
  /** The output-token cap to build the adapter with; the provider's default when absent. */
  maxTokens?: number;
}

export function keyVariables(def: ProviderDef): string[] {
  return [def.envVar, ...(def.fallbackEnvVars ?? [])].filter(Boolean);
}

function apiKey(def: ProviderDef, env: Record<string, string | undefined>): string | undefined {
  for (const name of keyVariables(def)) if (env[name]) return env[name];
  return undefined;
}

/** `provider/model` where the first part names a known provider. */
export function splitModelName(name: string): { provider: string; model: string } | undefined {
  const at = name.indexOf("/");
  if (at <= 0) return undefined;
  const provider = name.slice(0, at);
  const model = name.slice(at + 1);
  return providers[provider] && model ? { provider, model } : undefined;
}

/** Build an adapter, reading the key from `env` rather than the process. */
export function adapterFor(provider: string, model: string | undefined, env: Record<string, string | undefined>, maxTokens?: number): { ok: true; adapter: ModelAdapter; label: string } | { ok: false; error: string } {
  const def = providers[provider];
  if (!def) return { ok: false, error: `Unknown provider ${JSON.stringify(provider)}. Known: ${Object.keys(providers).join(", ")}.` };
  const key = apiKey(def, env);
  // Bedrock signs with AWS credentials rather than one key.
  if (def.requiresApiKey !== false && def.format !== "bedrock" && !key) {
    return { ok: false, error: `Provider ${def.name} needs an API key: set ${keyVariables(def).join(" or ")}.` };
  }
  try {
    const adapter = createAdapter({
      provider, ...(model ? { model } : {}), cache: true,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(key ? { apiKey: key } : {}),
      ...(def.format === "bedrock" ? {
        ...(env.AWS_REGION ? { region: env.AWS_REGION } : {}),
        ...(env.AWS_ACCESS_KEY_ID ? { accessKeyId: env.AWS_ACCESS_KEY_ID } : {}),
        ...(env.AWS_SECRET_ACCESS_KEY ? { secretAccessKey: env.AWS_SECRET_ACCESS_KEY } : {}),
        ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
      } : {}),
    });
    return { ok: true, adapter, label: `${provider}/${model ?? def.defaultModel}` };
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
  }
}

export const NO_MODEL_HELP = [
  "No model is configured, and lether never picks one on its own. Name one with:",
  "  --provider <id> --model <name>       on the command line, or",
  "  LETHER_PROVIDER / LETHER_MODEL       in the environment, or",
  "  \"models\": { \"lead\": \"<provider>/<model>\" }  in ~/.lether/settings.json",
  `Providers: ${Object.keys(providers).join(", ")}.`,
  "Each provider reads its key from its own variable, for example OPENROUTER_API_KEY or ANTHROPIC_API_KEY.",
].join("\n");

/** The lead model: flags, then the environment, then settings. */
export function resolveLeadModel(inputs: ModelInputs): ModelResolution {
  const { env } = inputs;
  const pick = (provider: string | undefined, model: string | undefined, from: ModelSetup["from"]): ModelResolution | undefined => {
    if (!provider && !model) return undefined;
    if (!provider) {
      const split = model ? splitModelName(model) : undefined;
      if (!split) return { ok: false, error: `The model ${JSON.stringify(model)} names no provider. Give --provider (or LETHER_PROVIDER), or write it as <provider>/<model>.\n${NO_MODEL_HELP}` };
      ({ provider, model } = split);
    }
    const built = adapterFor(provider, model, env, inputs.maxTokens);
    if (!built.ok) return built;
    const def = providers[provider]!;
    return {
      ok: true,
      setup: {
        model: built.adapter, label: built.label, from,
        ...(inputs.maxTokens !== undefined ? { outputLimit: inputs.maxTokens } : {}),
        ...(model ? {} : { note: `No model was named for ${provider}; using its default, ${def.defaultModel}. Pass --model to choose.` }),
      },
    };
  };
  const fromFlags = pick(inputs.provider, inputs.model, "flags");
  if (fromFlags) return fromFlags;
  const fromEnv = pick(env.LETHER_PROVIDER || undefined, env.LETHER_MODEL || undefined, "environment");
  if (fromEnv) return fromEnv;
  if (inputs.settingsLead) {
    const split = resolveNamedModel(inputs.settingsLead, env, inputs.maxTokens);
    if (split.ok) return { ok: true, setup: { model: split.adapter, label: split.label, from: "settings", ...(inputs.maxTokens !== undefined ? { outputLimit: inputs.maxTokens } : {}) } };
    return { ok: false, error: `models.lead in settings is ${JSON.stringify(inputs.settingsLead)}: ${split.error}` };
  }
  return { ok: false, error: NO_MODEL_HELP };
}

/**
 * A model a settings role names: `provider/model`, or a short name that an
 * environment variable `LETHER_MODEL_<NAME>` maps to `provider/model`
 * (`models.explore: "small"` with `LETHER_MODEL_SMALL=openrouter/x/y`).
 */
export function resolveNamedModel(name: string, env: Record<string, string | undefined>, maxTokens?: number): { ok: true; adapter: ModelAdapter; label: string } | { ok: false; error: string } {
  const alias = env[`LETHER_MODEL_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`];
  const full = splitModelName(name) ? name : alias;
  const split = full ? splitModelName(full) : undefined;
  if (!split) {
    return { ok: false, error: `${JSON.stringify(name)} is not <provider>/<model>${alias ? ` (LETHER_MODEL_${name.toUpperCase()} is ${JSON.stringify(alias)})` : `, and no LETHER_MODEL_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")} maps it to one`}.` };
  }
  return adapterFor(split.provider, split.model, env, maxTokens);
}

/** Stands in where a command must build a session but never prompts the model (doctor, rewind). */
export function unusableModel(reason: string): ModelAdapter {
  return {
    name: "none",
    setSystemPrompt() { /* nothing to prompt */ },
    async prompt() { throw new Error(reason); },
  };
}
