/**
 * A semantic provider for TypeScript and JavaScript that needs no server: the
 * compiler's LanguageService, in this process, one per tsconfig, kept warm.
 *
 * Files are read from disk on every request and versioned by modification
 * time and size, so an edit made by any tool is seen by the next question.
 * Parsed files are shared between projects through one document registry, so
 * the standard library is parsed once per session.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import type * as TS from "typescript";
import type { CodeDiagnostic, CodeLocation, CodePosition, SemanticProvider } from "../code/semantic.js";
import { columnToUtf16, confine, looksInside, preview, realRoot, toRelative, utf16ToColumn } from "./paths.js";

type TypeScript = typeof TS;

export const TYPESCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

export interface TypeScriptProviderOptions {
  root: string;
  /**
   * Whether the user trusts the repository. Default false: Lether's own
   * compiler answers, because loading the project's `typescript` runs code
   * from the repository.
   */
  trusted?: boolean;
  /**
   * Load `typescript` from the project's own `node_modules` when it has one,
   * so answers match the project's compiler. Default: `trusted`.
   */
  useProjectTypeScript?: boolean;
  /** A compiler module to use instead of resolving one; for tests and embedders. */
  typescript?: TypeScript;
}

export interface TypeScriptProvider extends SemanticProvider {
  /** Which compiler answers, and where it came from. */
  readonly compiler: { version: string; from: "project" | "lether" | "given"; path?: string };
}

/** With `useProject`, the project's `typescript` when it has one at its root; else Lether's own. */
export function loadTypeScript(root: string, useProject = false): { ts: TypeScript; from: "project" | "lether"; path?: string } {
  if (useProject) {
    // Only the root's own node_modules: `require.resolve` would also search every parent directory.
    const manifest = join(root, "node_modules", "typescript", "package.json");
    if (existsSync(manifest)) {
      try {
        const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version ?? "0";
        if (Number(version.split(".")[0]) >= 4) {
          const ts = createRequire(manifest)("typescript") as TypeScript;
          if (typeof ts.createLanguageService === "function") return { ts, from: "project", path: dirname(manifest) };
        }
      } catch {
        // A broken or incompatible install: fall back to Lether's compiler.
      }
    }
  }
  return { ts: createRequire(import.meta.url)("typescript") as TypeScript, from: "lether" };
}

/** "Cannot find module", and its variants that ask for an extension or a resolution mode. */
const UNRESOLVED_IMPORT = new Set([2307, 2792, 2834, 2835, 7016]);

const slash = (path: string) => (sep === "/" ? path : path.split(sep).join("/"));

function versionOf(fileName: string): string {
  try {
    const stat = statSync(fileName);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

class AbortError extends Error {
  override readonly name = "AbortError";
  constructor() { super("The request was cancelled."); }
}

interface Project {
  /** Absolute tsconfig path, or undefined for the inferred project. */
  config: string | undefined;
  configVersion: string;
  options: TS.CompilerOptions;
  fileNames: Set<string>;
  /** Files asked about that the config does not list (inferred project only). */
  roots: Set<string>;
  references: string[];
  /** Files already found missing from `fileNames`, so a re-parse is not repeated for them. */
  notListed: Set<string>;
  /**
   * Files whose last diagnostics included an import that did not resolve. An
   * incremental program reuses an unchanged file's failed resolutions even
   * after the missing file is created, so these are resolved again each time.
   */
  unresolved: Set<string>;
  service: TS.LanguageService;
  host: TS.LanguageServiceHost;
}

export function createTypeScriptProvider(options: TypeScriptProviderOptions): TypeScriptProvider {
  const root = realRoot(options.root);
  const loaded = options.typescript
    ? { ts: options.typescript, from: "given" as const }
    : loadTypeScript(root, options.useProjectTypeScript ?? options.trusted ?? false);
  const ts = loaded.ts;
  const registry = ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames, root);
  const configured = new Map<string, Project>();
  let inferred: Project | undefined;
  let signal: AbortSignal | undefined;
  let disposed = false;

  const inferredOptions: TS.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    // What editors use for a file with no tsconfig.
    strictNullChecks: true,
    strictFunctionTypes: true,
    skipLibCheck: true,
    resolveJsonModule: true,
    esModuleInterop: true,
    allowNonTsExtensions: true,
    noEmit: true,
  };

  function makeService(project: Omit<Project, "service" | "host">, directory: string): Project {
    const host: TS.LanguageServiceHost = {
      getCompilationSettings: () => project.options,
      getScriptFileNames: () => [...project.fileNames, ...project.roots],
      getScriptVersion: versionOf,
      getScriptSnapshot: (fileName) => {
        try {
          return ts.ScriptSnapshot.fromString(readFileSync(fileName, "utf8"));
        } catch {
          return undefined;
        }
      },
      getProjectReferences: () => project.references.map((path) => ({ path })),
      getCurrentDirectory: () => directory,
      getDefaultLibFileName: (compilerOptions) => ts.getDefaultLibFilePath(compilerOptions),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
      realpath: ts.sys.realpath!,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getCancellationToken: () => ({ isCancellationRequested: () => signal?.aborted ?? false }),
    };
    // Not in the public typings, but read by every LanguageService since TypeScript 4.
    (host as { hasInvalidatedResolutions?: (path: string) => boolean }).hasInvalidatedResolutions = (path) => project.unresolved.has(path);
    return { ...project, host, service: ts.createLanguageService(host, registry) };
  }

  function parseConfig(config: string): Omit<Project, "service" | "host"> {
    const host: TS.ParseConfigFileHost = {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined,
    };
    const parsed = ts.getParsedCommandLineOfConfigFile(config, { noEmit: true }, host);
    return {
      config,
      configVersion: versionOf(config),
      options: parsed?.options ?? inferredOptions,
      fileNames: new Set((parsed?.fileNames ?? []).map((name) => slash(resolve(name)))),
      roots: new Set(),
      references: (parsed?.projectReferences ?? []).map((reference) => ts.resolveProjectReferencePath(reference)),
      notListed: new Set(),
      unresolved: new Set(),
    };
  }

  function configuredProject(config: string): Project {
    let project = configured.get(config);
    if (project && project.configVersion !== versionOf(config)) {
      project.service.dispose();
      project = undefined;
    }
    if (!project) {
      project = makeService(parseConfig(config), dirname(config));
      configured.set(config, project);
    }
    return project;
  }

  /** Re-read a config whose file list may predate a file just created. */
  function reparse(project: Project): Project {
    const config = project.config!;
    project.service.dispose();
    const fresh = makeService(parseConfig(config), dirname(config));
    configured.set(config, fresh);
    return fresh;
  }

  function includes(project: Project, fileName: string, depth = 0): Project | undefined {
    if (project.fileNames.has(fileName)) return project;
    if (depth < 4) {
      for (const reference of project.references) {
        if (!existsSync(reference)) continue;
        const found = includes(configuredProject(reference), fileName, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  }

  /** The project a file belongs to: the nearest tsconfig or jsconfig, up to the root, that lists it; else the inferred one. */
  function projectFor(fileName: string): Project {
    let directory = dirname(fileName);
    for (;;) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const config = join(directory, name);
        if (!existsSync(config)) continue;
        let project = configuredProject(config);
        let found = includes(project, fileName);
        if (!found && !project.notListed.has(fileName)) {
          project = reparse(project);
          found = includes(project, fileName);
          if (!found) project.notListed.add(fileName);
        }
        if (found) return found;
      }
      if (directory === root || !directory.startsWith(root)) break;
      directory = dirname(directory);
    }
    inferred ??= makeService({
      config: undefined, configVersion: "", options: inferredOptions, fileNames: new Set(), roots: new Set(), references: [], notListed: new Set(), unresolved: new Set(),
    }, root);
    inferred.roots.add(fileName);
    return inferred;
  }

  /**
   * The service and source file for a path. A file the current program has
   * not seen may be new, and imports that failed to resolve before it existed
   * are reused by an incremental program, so the service starts over then.
   * The document registry keeps every parsed file, so this costs a re-check,
   * not a re-parse.
   */
  function open(path: string): { project: Project; fileName: string; source: TS.SourceFile } {
    if (disposed) throw new Error("The TypeScript provider has been disposed.");
    const fileName = slash(confine(root, path));
    if (!existsSync(fileName)) throw new Error(`${path} does not exist.`);
    let project = projectFor(fileName);
    let source = project.service.getProgram()?.getSourceFile(fileName);
    if (!source) {
      project.service.dispose();
      project = makeService(project, project.config ? dirname(project.config) : root);
      if (project.config) configured.set(project.config, project);
      else inferred = project;
      source = project.service.getProgram()?.getSourceFile(fileName);
    }
    if (!source) throw new Error(`TypeScript could not load ${path}.`);
    return { project, fileName, source };
  }

  function offsetOf(source: TS.SourceFile, at: CodePosition): number {
    const starts = source.getLineStarts();
    if (at.line < 1 || at.line > starts.length) throw new Error(`${at.path} has ${starts.length} lines; there is no line ${at.line}.`);
    const lineText = lineOf(source, at.line - 1);
    return starts[at.line - 1]! + columnToUtf16(lineText, at.column);
  }

  function lineOf(source: TS.SourceFile, line: number): string {
    const starts = source.getLineStarts();
    const end = line + 1 < starts.length ? starts[line + 1]! : source.text.length;
    return source.text.slice(starts[line]!, end).replace(/\r?\n$/, "");
  }

  function position(source: TS.SourceFile, offset: number): { line: number; column: number; text: string } {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    const text = lineOf(source, line);
    return { line: line + 1, column: utf16ToColumn(text, character), text };
  }

  function location(project: Project, fileName: string, span: TS.TextSpan): CodeLocation | undefined {
    const path = toRelative(root, fileName);
    if (!path) return undefined;
    const source = project.service.getProgram()?.getSourceFile(fileName);
    if (!source) return { path, line: 1, column: 1 };
    const start = position(source, span.start);
    const end = position(source, span.start + span.length);
    const shown = preview(start.text);
    return { path, line: start.line, column: start.column, endLine: end.line, endColumn: end.column, ...(shown ? { preview: shown } : {}) };
  }

  /** Run synchronous compiler work with the caller's signal as the cancellation token. */
  function guarded<T>(given: AbortSignal | undefined, work: () => T): T {
    if (given?.aborted) throw new AbortError();
    signal = given;
    try {
      return work();
    } catch (cause) {
      if (cause instanceof ts.OperationCanceledException) throw new AbortError();
      throw cause;
    } finally {
      signal = undefined;
    }
  }

  function dedupe(locations: Array<CodeLocation | undefined>): CodeLocation[] {
    const seen = new Set<string>();
    const out: CodeLocation[] = [];
    for (const entry of locations) {
      if (!entry) continue;
      const key = `${entry.path}:${entry.line}:${entry.column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    return out;
  }

  const severity = (category: TS.DiagnosticCategory): CodeDiagnostic["severity"] =>
    category === ts.DiagnosticCategory.Error ? "error" : category === ts.DiagnosticCategory.Warning ? "warning" : "info";

  return {
    compiler: { version: ts.version, from: loaded.from, ...("path" in loaded && loaded.path ? { path: loaded.path } : {}) },

    supports(path) {
      return !disposed && TYPESCRIPT_EXTENSIONS.has(extname(path).toLowerCase()) && looksInside(root, path);
    },

    async definition(at, given) {
      return guarded(given, () => {
        const { project, fileName, source } = open(at.path);
        const found = project.service.getDefinitionAtPosition(fileName, offsetOf(source, at)) ?? [];
        return dedupe(found.map((entry) => location(project, entry.fileName, entry.textSpan)));
      });
    },

    async references(at, given) {
      return guarded(given, () => {
        const { project, fileName, source } = open(at.path);
        const found = project.service.getReferencesAtPosition(fileName, offsetOf(source, at)) ?? [];
        return dedupe(found.map((entry) => location(project, entry.fileName, entry.textSpan)));
      });
    },

    async hover(at, given) {
      return guarded(given, () => {
        const { project, fileName, source } = open(at.path);
        const info = project.service.getQuickInfoAtPosition(fileName, offsetOf(source, at));
        if (!info) return undefined;
        const parts = [ts.displayPartsToString(info.displayParts)];
        const documentation = ts.displayPartsToString(info.documentation);
        if (documentation) parts.push(documentation);
        for (const tag of info.tags ?? []) parts.push(`@${tag.name}${tag.text ? ` ${ts.displayPartsToString(tag.text)}` : ""}`);
        const text = parts.filter(Boolean).join("\n\n");
        return text.length > 4000 ? `${text.slice(0, 4000)}…` : text || undefined;
      });
    },

    async diagnostics(paths, given) {
      return guarded(given, () => {
        const out: CodeDiagnostic[] = [];
        for (const path of paths) {
          if (!TYPESCRIPT_EXTENSIONS.has(extname(path).toLowerCase())) continue;
          const absolute = confine(root, path);
          if (!existsSync(absolute)) continue;
          const { project, fileName, source } = open(path);
          const relativePath = toRelative(root, absolute)!;
          const found = [...project.service.getSyntacticDiagnostics(fileName), ...project.service.getSemanticDiagnostics(fileName)];
          const key = ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase();
          if (found.some((diagnostic) => UNRESOLVED_IMPORT.has(diagnostic.code))) project.unresolved.add(key);
          else project.unresolved.delete(key);
          for (const diagnostic of found) {
            if (diagnostic.start === undefined) continue;
            const at = position(source, diagnostic.start);
            out.push({
              path: relativePath,
              line: at.line,
              column: at.column,
              severity: severity(diagnostic.category),
              message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
              source: "ts",
              code: `TS${diagnostic.code}`,
            });
          }
        }
        return out;
      });
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const project of configured.values()) project.service.dispose();
      inferred?.service.dispose();
      configured.clear();
      inferred = undefined;
    },
  };
}
