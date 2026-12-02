/**
 * Function scope — which registered {@link ToolFn}s a REPL lets one model
 * request see and call. The mounters' `include` / `filter` options resolve
 * here; the sessions enforce the result on discovery and on every call.
 */
import type { IGloveRunnable } from "glove-core/glove";
import type { ToolSelectionContext } from "glove-core/core";
import type { ToolFn } from "./catalog";

/**
 * Choose which registered functions enter a REPL's scope, before each model
 * request. With neither, every registered function is in scope.
 */
export interface FnScopeOptions {
  /** Pointed at a single function: asked per function. */
  include?: (fn: ToolFn, context: ToolSelectionContext) => boolean | Promise<boolean>;
  /** Over the whole catalog: given the functions that passed `include`, return the ones in scope (matched by name). */
  filter?: (
    fns: ReadonlyArray<ToolFn>,
    context: ToolSelectionContext,
  ) => ReadonlyArray<{ readonly name: string }> | Promise<ReadonlyArray<{ readonly name: string }>>;
}

/** The names in scope; `undefined` means every registered function. */
export type FnScope = ReadonlySet<string> | undefined;

/**
 * The scope for one tool call. `selection` is the context the calling model
 * request chose its tools with (glove passes it to every tool); absent outside
 * the agent loop.
 */
export type FnScopeResolver = (
  selection?: ToolSelectionContext,
  glove?: IGloveRunnable,
  signal?: AbortSignal,
) => Promise<FnScope>;

/**
 * Resolve {@link FnScopeOptions} against a catalog. The scope is worked out
 * once per model request — every call from one response shares its selection
 * context — so a program and the discovery calls beside it see the same
 * functions. Outside the agent loop it is worked out per call, from the
 * conversation so far.
 */
export function createFnScope(list: () => ReadonlyArray<ToolFn>, options: FnScopeOptions = {}): FnScopeResolver {
  const { include, filter } = options;
  if (!include && !filter) return async () => undefined;

  const resolve = async (context: ToolSelectionContext): Promise<ReadonlySet<string>> => {
    const fns = [...list()];
    const included = include ? await Promise.all(fns.map((fn) => include(fn, context))) : [];
    let inScope = include ? fns.filter((_, index) => included[index]) : fns;
    if (filter) {
      const kept = new Set((await filter(inScope, context)).map((fn) => fn.name));
      inScope = inScope.filter((fn) => kept.has(fn.name));
    }
    return new Set(inScope.map((fn) => fn.name));
  };

  const perRequest = new WeakMap<ToolSelectionContext, Promise<ReadonlySet<string>>>();
  return async (selection, glove, signal) => {
    if (!selection) {
      return resolve({ messages: glove ? await glove.store.getMessages() : [], tools: glove?.tools ?? [], signal });
    }
    let scope = perRequest.get(selection);
    if (!scope) {
      scope = resolve(selection);
      perRequest.set(selection, scope);
    }
    return scope;
  };
}

/** The functions of `fns` in `scope`. */
export function fnsInScope(fns: ReadonlyArray<ToolFn>, scope: FnScope): ToolFn[] {
  return scope ? fns.filter((fn) => scope.has(fn.name)) : [...fns];
}
