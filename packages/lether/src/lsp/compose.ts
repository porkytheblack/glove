/**
 * One provider for a whole project: each file goes to the language server
 * installed for its language, else to the in-process TypeScript provider for
 * TypeScript and JavaScript, else nowhere.
 */
import type { CodeDiagnostic, SemanticProvider } from "../code/semantic.js";
import { createLspPool, type LspPool, type LspPoolOptions } from "./pool.js";
import { createTypeScriptProvider, type TypeScriptProvider, type TypeScriptProviderOptions } from "./typescript.js";

export interface SemanticProviderOptions extends Omit<LspPoolOptions, "root"> {
  root: string;
  /** False to use no language servers at all, only the in-process TypeScript provider. Default true. */
  languageServers?: boolean;
  /** Passed to the TypeScript provider. Default: `trusted`. */
  useProjectTypeScript?: TypeScriptProviderOptions["useProjectTypeScript"];
}

export interface ComposedProvider extends SemanticProvider {
  readonly pool: LspPool | undefined;
  readonly typescript: TypeScriptProvider;
}

export function createSemanticProvider(options: SemanticProviderOptions): ComposedProvider {
  const { root, languageServers = true, useProjectTypeScript, ...poolOptions } = options;
  const trusted = options.trusted ?? false;
  const pool = languageServers ? createLspPool({ root, ...poolOptions, trusted }) : undefined;
  // Loading the compiler is deferred to first use: a session that never asks pays nothing.
  let typescript: TypeScriptProvider | undefined;
  let disposed = false;
  const ts = (): TypeScriptProvider => (typescript ??= createTypeScriptProvider({ root, trusted, ...(useProjectTypeScript !== undefined ? { useProjectTypeScript } : {}) }));
  const TS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

  /** Checked per call, so a server that becomes unavailable hands its files to the fallback. */
  function route(path: string): SemanticProvider | undefined {
    if (disposed) return undefined;
    if (pool?.supports(path)) return pool;
    if (TS_FILE.test(path) && ts().supports(path)) return ts();
    return undefined;
  }

  function routed(path: string): SemanticProvider {
    const provider = route(path);
    if (!provider) throw new Error(`No semantic support for ${path}: no language server for it is installed.`);
    return provider;
  }

  return {
    get pool() { return pool; },
    get typescript() { return ts(); },
    supports: (path) => route(path) !== undefined,
    definition: async (at, signal) => routed(at.path).definition(at, signal),
    references: async (at, signal) => routed(at.path).references(at, signal),
    hover: async (at, signal) => routed(at.path).hover(at, signal),
    async diagnostics(paths, signal) {
      const groups = new Map<SemanticProvider, string[]>();
      for (const path of paths) {
        const provider = route(path);
        if (!provider) continue;
        groups.set(provider, [...(groups.get(provider) ?? []), path]);
      }
      const results: CodeDiagnostic[][] = await Promise.all([...groups].map(([provider, group]) => provider.diagnostics(group, signal)));
      return results.flat();
    },
    async dispose() {
      disposed = true;
      await Promise.all([pool?.dispose(), typescript?.dispose()]);
    },
  };
}
