/**
 * A thin wrapper around the model: counts requests, every thread and
 * compaction included. Tool result sizes come from Lether's gateway records
 * (`resultChars`), which measure the text the model receives.
 */
import type { ModelAdapter, ModelSource } from "glove-core";

export interface ModelStats {
  requests: number;
  /** Requests that threw. */
  failures: number;
}

export function newStats(): ModelStats {
  return { requests: 0, failures: 0 };
}

function wrap(inner: ModelAdapter, stats: ModelStats): ModelAdapter {
  return {
    name: inner.name,
    setSystemPrompt: (systemPrompt) => inner.setSystemPrompt(systemPrompt),
    async prompt(request, notify, signal) {
      stats.requests++;
      try {
        return await inner.prompt(request, notify, signal);
      } catch (cause) {
        stats.failures++;
        throw cause;
      }
    },
  };
}

/** The same model, counted. A function source stays a function, so per-request choice still works. */
export function counted(source: ModelSource, stats: ModelStats): ModelSource {
  return () => wrap(typeof source === "function" ? source() : source, stats);
}
