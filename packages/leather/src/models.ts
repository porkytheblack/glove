import type { ModelAdapter } from "glove-core";
import { createAdapter, providers, resolveProviderApiKey } from "glove-core/models/providers";
import type { LeatherConfig } from "./config.js";
import { DemoModel } from "./demo-model.js";
import { demoScript } from "./demo-scripts.js";

/** Which providers Leather tries, in order, when no model is configured; and its pick for each. */
const PREFERRED: ReadonlyArray<readonly [provider: string, model: string]> = [
  ["anthropic", "claude-sonnet-5-5"],
  ["openrouter", "anthropic/claude-sonnet-4"],
  ["openai", "gpt-4.1"],
  ["gemini", "gemini-3.6-flash"],
];

export interface ModelChoice {
  readonly provider: string;
  readonly model: string;
}

/**
 * `provider/model` from LEATHER_MODEL or leather.json, else the first provider
 * with a key in the environment. OpenRouter-style names keep their slash:
 * `openrouter/anthropic/claude-sonnet-4`.
 */
export function chooseModel(config: LeatherConfig): ModelChoice {
  const named = process.env.LEATHER_MODEL ?? config.model;
  if (named) {
    const slash = named.indexOf("/");
    const provider = slash > 0 ? named.slice(0, slash) : named;
    if (!providers[provider]) {
      throw new Error(`Unknown provider "${provider}" in model "${named}". Use provider/model, with one of: ${Object.keys(providers).join(", ")}.`);
    }
    const model = slash > 0 ? named.slice(slash + 1) : PREFERRED.find(([id]) => id === provider)?.[1] ?? providers[provider]!.defaultModel;
    return { provider, model };
  }
  for (const [provider, model] of PREFERRED) {
    if (resolveProviderApiKey(providers[provider]!)) return { provider, model };
  }
  throw new Error(
    "Leather has no model. Set ANTHROPIC_API_KEY (or OPENROUTER_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY), " +
      'or name one in leather.json: { "model": "provider/model" }.',
  );
}

/**
 * The model for a run. With LEATHER_DEMO=1 (tests only), a message can name a
 * scripted model in its context (`demo`) to stand in for the provider.
 */
export function leatherModel(config: LeatherConfig, demo?: unknown): ModelAdapter {
  if (process.env.LEATHER_DEMO === "1" && typeof demo === "string") return new DemoModel("leather", demoScript(demo));
  const { provider, model } = chooseModel(config);
  return createAdapter({ provider, model, stream: true, cache: true });
}
