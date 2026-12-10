/**
 * A thin wrapper around the model: counts requests and measures the tool
 * results the model is actually sent.
 *
 * Lether's gateway records carry no result size, so the largest tool result
 * is read here, from the requests: each result is keyed by its call id and
 * measured at the largest size it was ever sent at (results shrink to a
 * summary later in a conversation).
 */
import type { ModelAdapter, ModelSource, ToolResult } from "glove-core";

export interface ModelStats {
  requests: number;
  /** Requests that threw. */
  failures: number;
  /** Largest tool result per call id, in characters as sent. */
  results: Map<string, { tool: string; chars: number }>;
}

export function newStats(): ModelStats {
  return { requests: 0, failures: 0, results: new Map() };
}

/** The text a tool result puts in front of the model. */
export function resultText(result: ToolResult["result"]): string {
  const body = typeof result.data === "string" ? result.data : result.data === undefined || result.data === null ? "" : JSON.stringify(result.data);
  // An error result's message usually repeats its data; count the longer of the two, not both.
  const message = result.message ?? "";
  return body.length >= message.length ? body : message;
}

function wrap(inner: ModelAdapter, stats: ModelStats): ModelAdapter {
  return {
    name: inner.name,
    setSystemPrompt: (systemPrompt) => inner.setSystemPrompt(systemPrompt),
    async prompt(request, notify, signal) {
      stats.requests++;
      let unnamed = 0;
      for (const message of request.messages) {
        for (const result of message.tool_results ?? []) {
          const key = result.call_id ?? `unnamed_${stats.requests}_${unnamed++}`;
          const chars = resultText(result.result).length;
          const known = stats.results.get(key);
          if (!known || chars > known.chars) stats.results.set(key, { tool: result.tool_name, chars });
        }
      }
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

export function largestResult(stats: ModelStats): { chars: number; tool: string | null } {
  let best: { chars: number; tool: string | null } = { chars: 0, tool: null };
  for (const entry of stats.results.values()) if (entry.chars > best.chars) best = { chars: entry.chars, tool: entry.tool };
  return best;
}
