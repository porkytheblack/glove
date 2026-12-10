/**
 * The semantic provider of an assembled Lether: one per session, shared by
 * the code tool and edit diagnostics, and kept from running anything the
 * repository ships until the repository is trusted.
 */
import { realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import type { SemanticProvider } from "../code/semantic.js";
import { createSemanticProvider, type ComposedProvider } from "../lsp/compose.js";
import { KNOWN_SERVERS, resolveServer, type LspServerSpec } from "../lsp/pool.js";

function inside(root: string, path: string): boolean {
  let real = path;
  try { real = realpathSync(path); } catch { /* a missing directory holds nothing */ }
  return real === root || real.startsWith(root + sep);
}

/** `PATH` without relative entries and without any directory inside the project. */
export function pathOutside(root: string, path: string): string {
  return path.split(delimiter).filter((entry) => entry && isAbsolute(entry) && !inside(root, resolve(entry))).join(delimiter);
}

/**
 * The known servers with each command fixed to a binary found on `PATH`
 * outside the project. The pool looks in the project's `node_modules/.bin`
 * first for a bare name; an absolute command skips that, so an untrusted
 * repository cannot put its own `typescript-language-server` in the way.
 */
export function serversOutside(root: string, path: string): LspServerSpec[] {
  const searchPath = pathOutside(root, path);
  const out: LspServerSpec[] = [];
  for (const spec of KNOWN_SERVERS) {
    // Each candidate is absolute, so `resolveServer` only checks it can run.
    const binary = searchPath.split(delimiter)
      .map((directory) => resolveServer(root, join(directory, spec.command)))
      .find((found): found is string => found !== undefined && !inside(root, found));
    if (binary) out.push({ ...spec, command: binary });
  }
  return out;
}

export interface SharedSemantic {
  /** For the code and diagnostics extensions: disposing it does nothing. */
  shared: SemanticProvider;
  provider: ComposedProvider;
  /** Release the servers. Safe to call more than once. */
  dispose(): Promise<void>;
}

export function sharedSemantic(options: { root: string; trusted: boolean; path?: string }): SharedSemantic {
  const path = options.path ?? process.env.PATH ?? "";
  // Untrusted, the pool and the TypeScript provider already keep to binaries outside the
  // project and to Lether's compiler; the absolute table here is a second line of defence.
  const provider = createSemanticProvider(options.trusted
    ? { root: options.root, path, trusted: true }
    : { root: options.root, path: pathOutside(options.root, path), servers: serversOutside(options.root, path), trusted: false });
  let disposed: Promise<void> | undefined;
  const shared: SemanticProvider = {
    supports: (file) => provider.supports(file),
    definition: (at, signal) => provider.definition(at, signal),
    references: (at, signal) => provider.references(at, signal),
    hover: (at, signal) => provider.hover(at, signal),
    diagnostics: (paths, signal) => provider.diagnostics(paths, signal),
    // Two extensions hold it; the assembly disposes it once, after both.
    dispose: async () => {},
  };
  return { shared, provider, dispose: () => (disposed ??= provider.dispose()) };
}
