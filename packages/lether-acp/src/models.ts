/**
 * Which model a session runs on. Keys come from the environment the editor
 * starts the adapter with; nothing here logs in or stores a key.
 *
 * `LETHER_MODEL` names the lead model as `provider/model`
 * (`openrouter/deepseek/deepseek-v4.1-flash`); without it, the first provider
 * whose key is set is used with its default model. `LETHER_MODELS` (comma
 * separated, same form) lists more models the editor may switch to.
 */
import { createAdapter, providers } from "glove-core";
import type { ModelChoice } from "lether";

export interface ModelEntry {
  /** What the editor shows and sends back: `provider/model`, or "default" for a model the host passed in. */
  id: string;
  name: string;
  choice: ModelChoice;
}

export interface ModelCatalogue {
  /** The model a new session starts on; undefined when none can be made. */
  initial?: ModelEntry;
  /** Every model a session may switch to, the initial one first. */
  entries: ModelEntry[];
  /** Why there is no model, for the editor to show. */
  missing?: string;
}

type Env = Record<string, string | undefined>;

function keyFor(provider: string, env: Env): string | undefined {
  const def = providers[provider];
  if (!def) return undefined;
  for (const name of [def.envVar, ...(def.fallbackEnvVars ?? [])]) {
    const value = name ? env[name] : undefined;
    if (value) return value;
  }
  return undefined;
}

/**
 * A model for `provider/model`, made from glove-core's provider registry; undefined when the provider is unknown or has no key.
 * `maxTokens` is the adapter's output-token cap (the provider's default when absent).
 */
export function providerModel(name: string, env: Env, maxTokens?: number): ModelChoice | undefined {
  const slash = name.indexOf("/");
  const provider = slash < 0 ? name : name.slice(0, slash);
  const model = slash < 0 ? undefined : name.slice(slash + 1);
  const def = providers[provider];
  if (!def) return undefined;
  const apiKey = keyFor(provider, env);
  // Bedrock reads AWS credentials itself; a provider that needs no key (a local server) is fine without one.
  if (!apiKey && def.requiresApiKey !== false && def.format !== "bedrock") return undefined;
  let adapter: ReturnType<typeof createAdapter> | undefined;
  // Made on first use: a session that never runs a turn opens no client.
  return () => (adapter ??= createAdapter({ provider, ...(model ? { model } : {}), ...(apiKey ? { apiKey } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}), cache: true }));
}

function firstWithKey(env: Env): string | undefined {
  for (const def of Object.values(providers)) {
    if (def.requiresApiKey === false || def.format === "bedrock") continue;
    if (keyFor(def.id, env)) return `${def.id}/${def.defaultModel}`;
  }
  return undefined;
}

/**
 * The models a connection offers. `host` is a model the embedding program
 * passed in (tests, `lether acp` with its own flags); `resolve` maps names
 * the way `assemble`'s `resolveModel` does and is asked before the registry.
 */
export function modelCatalogue(env: Env, host?: ModelChoice, resolve?: (name: string) => ModelChoice | undefined, maxTokens?: number): ModelCatalogue {
  const entries: ModelEntry[] = [];
  const add = (id: string, choice: ModelChoice | undefined): void => {
    if (choice && !entries.some((entry) => entry.id === id)) entries.push({ id, name: id, choice });
  };
  const named = (name: string) => resolve?.(name) ?? providerModel(name, env, maxTokens);
  if (host) {
    const label = typeof host === "object" && typeof host.name === "string" && host.name ? host.name : "default";
    entries.push({ id: "default", name: label, choice: host });
  }
  const lead = env.LETHER_MODEL?.trim();
  if (lead) add(lead, named(lead));
  else if (!host) {
    const found = firstWithKey(env);
    if (found) add(found, named(found));
  }
  for (const name of (env.LETHER_MODELS ?? "").split(",").map((part) => part.trim()).filter(Boolean)) add(name, named(name));
  if (!entries.length) {
    return {
      entries,
      missing: lead
        ? `LETHER_MODEL is ${lead}, which is not a provider/model this host can start: the provider is unknown or its API key is not set in the environment.`
        : "No model is configured. Set LETHER_MODEL=provider/model (for example openrouter/deepseek/deepseek-v4.1-flash) and the provider's API key (for example OPENROUTER_API_KEY) in the environment the editor starts lether-acp with.",
    };
  }
  return { initial: entries[0]!, entries };
}
