/**
 * Models chosen by the daemon's own configuration: a default and a few named
 * ones, each a provider and model for glove-core's `createAdapter`. A request
 * can only pick one of these names; it can never supply a URL or a key.
 */
import type { ModelAdapter } from "glove-core";
import { createAdapter } from "glove-core/models/providers";
import type { ModelChoice } from "lether";

export interface ModelSpec {
  provider: string;
  model?: string;
  /** The adapter's output-token cap; the provider's default when absent. */
  maxTokens?: number;
}

/** "provider:model" or "provider" (its default model). */
export function parseModelSpec(text: string): ModelSpec {
  const at = text.indexOf(":");
  const provider = (at < 0 ? text : text.slice(0, at)).trim();
  const model = at < 0 ? undefined : text.slice(at + 1).trim();
  if (!/^[a-z0-9-]+$/i.test(provider)) throw new Error(`Invalid model spec ${JSON.stringify(text)}: expected provider:model.`);
  return { provider, ...(model ? { model } : {}) };
}

const defaultCreate = (spec: ModelSpec): ModelAdapter => createAdapter({
  provider: spec.provider, ...(spec.model ? { model: spec.model } : {}), ...(spec.maxTokens !== undefined ? { maxTokens: spec.maxTokens } : {}), cache: true,
});

/**
 * A `resolveModel` over a default and named specs. Each call makes a new
 * adapter: an adapter carries its system prompt, so sessions do not share one.
 */
export function modelsFromSpecs(defaults: ModelSpec, named: Record<string, ModelSpec> = {}, create: (spec: ModelSpec) => ModelAdapter = defaultCreate): (name: string | undefined) => ModelChoice | undefined {
  return (name) => {
    if (name === undefined || name === "default") return create(defaults);
    const spec = Object.hasOwn(named, name) ? named[name] : undefined;
    return spec ? create(spec) : undefined;
  };
}
