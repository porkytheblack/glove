/**
 * The contract between the `code` tool and whatever answers semantic
 * questions about code (a language server pool, a compiler API).
 *
 * Paths are relative to the project root with forward slashes. Lines and
 * columns start at 1, and a column counts Unicode code points, not UTF-16
 * units. Methods reject for a position they cannot answer: an invalid
 * position, a path outside the root, or a provider that is unavailable.
 * Callers that face the model turn a rejection into a failed result.
 */
export interface CodePosition {
  path: string;
  line: number;
  column: number;
}

export interface CodeLocation {
  path: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** The source line at `line`, trimmed, when the provider has it. */
  preview?: string;
}

export interface CodeDiagnostic {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  message: string;
  /** "ts", "eslint", "rustc" … */
  source?: string;
  /** "TS2322" */
  code?: string;
}

export interface SemanticProvider {
  /** True when this provider can answer for the file (by language). Cheap: no process is started. */
  supports(path: string): boolean;
  definition(at: CodePosition, signal?: AbortSignal): Promise<CodeLocation[]>;
  references(at: CodePosition, signal?: AbortSignal): Promise<CodeLocation[]>;
  /** Type and documentation at a position, as plain text. */
  hover(at: CodePosition, signal?: AbortSignal): Promise<string | undefined>;
  /**
   * Current diagnostics for these files, read from disk as they are now.
   * Files the provider does not support are left out of the result.
   */
  diagnostics(paths: ReadonlyArray<string>, signal?: AbortSignal): Promise<CodeDiagnostic[]>;
  /** Stop every process this provider started. */
  dispose(): Promise<void>;
}

/** The identity of a diagnostic for comparing before and after an edit: position-free, so a shifted line is not "new". */
export function diagnosticKey(diagnostic: CodeDiagnostic): string {
  return `${diagnostic.path}|${diagnostic.severity}|${diagnostic.code ?? ""}|${diagnostic.message}`;
}
