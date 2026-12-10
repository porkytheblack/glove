/**
 * The structural index's storage: SQLite through Node's built-in `node:sqlite`.
 *
 * One database per project root, under the session's state directory, so it
 * survives between runs and is never written into the checkout.
 */
import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { hashContent } from "../workbench.js";
import type { CodeAlias, CodeImport, CodeRef, CodeSymbol, LanguageName, ParsedFile } from "./parse.js";

type SqliteModule = typeof import("node:sqlite");

/** Bump when the schema or what the parser extracts changes: the index is then rebuilt. */
const SCHEMA_VERSION = "4";

let sqlite: Promise<SqliteModule> | undefined;

/**
 * Load `node:sqlite` without its one-time ExperimentalWarning. Only that
 * warning is dropped, only while the module loads; every other warning
 * passes through unchanged.
 */
export function loadSqlite(): Promise<SqliteModule> {
  sqlite ??= (async () => {
    const original = process.emitWarning;
    process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
      const message = typeof warning === "string" ? warning : warning.message;
      if (/SQLite is an experimental feature/.test(message)) return;
      return (original as (...args: unknown[]) => void).call(process, warning, ...rest);
    } as typeof process.emitWarning;
    try {
      return await import("node:sqlite");
    } catch (cause) {
      throw new Error(`The code index needs node:sqlite (Node 22.13 or later): ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      process.emitWarning = original;
    }
  })();
  return sqlite;
}

export interface FileRow {
  id: number;
  path: string;
  hash: string;
  language: LanguageName;
  lines: number;
  size: number;
  mtime: number;
}

export interface SymbolRow extends CodeSymbol {
  path: string;
}

export interface RefRow extends CodeRef {
  path: string;
}

export interface ImportRow extends CodeImport {
  path: string;
}

export interface AliasRow extends CodeAlias {
  path: string;
}

export class IndexDb {
  private readonly statements = new Map<string, StatementSync>();

  private constructor(readonly db: DatabaseSync, readonly location: string) {}

  static async open(stateDir: string, root: string): Promise<IndexDb> {
    const { DatabaseSync } = await loadSqlite();
    const file = join(stateDir, `code-index-${hashContent(root)}.sqlite`);
    const db = new DatabaseSync(file);
    // Two Lether processes on one checkout share the file: wait for a lock rather than fail.
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const store = new IndexDb(db, file);
    store.migrate();
    return store;
  }

  private migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const version = (this.db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined)?.value;
    if (version === SCHEMA_VERSION) return;
    this.db.exec(`
      DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS symbols; DROP TABLE IF EXISTS imports; DROP TABLE IF EXISTS refs; DROP TABLE IF EXISTS aliases;
      CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, hash TEXT NOT NULL, language TEXT NOT NULL, lines INTEGER NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL);
      CREATE TABLE symbols (file INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, container TEXT, line INTEGER NOT NULL, end_line INTEGER NOT NULL, exported INTEGER NOT NULL, signature TEXT NOT NULL, shape TEXT NOT NULL, doc TEXT);
      CREATE INDEX symbols_name ON symbols (name);
      CREATE INDEX symbols_file ON symbols (file);
      CREATE TABLE imports (file INTEGER NOT NULL, source TEXT NOT NULL, names TEXT NOT NULL, line INTEGER NOT NULL, reexport INTEGER NOT NULL);
      CREATE INDEX imports_file ON imports (file);
      CREATE TABLE refs (file INTEGER NOT NULL, name TEXT NOT NULL, line INTEGER NOT NULL, call INTEGER NOT NULL);
      CREATE INDEX refs_name ON refs (name);
      CREATE INDEX refs_file ON refs (file);
      CREATE TABLE aliases (file INTEGER NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, source TEXT, line INTEGER NOT NULL);
      CREATE INDEX aliases_name ON aliases (name);
      CREATE INDEX aliases_file ON aliases (file);
    `);
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(SCHEMA_VERSION);
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  files(): FileRow[] {
    return this.statement("SELECT id, path, hash, language, lines, size, mtime FROM files").all() as unknown as FileRow[];
  }

  file(path: string): FileRow | undefined {
    return this.statement("SELECT id, path, hash, language, lines, size, mtime FROM files WHERE path = ?").get(path) as unknown as FileRow | undefined;
  }

  /** The file's content is unchanged; only its stat moved (a touch, a checkout of the same blob). */
  touch(path: string, size: number, mtime: number): void {
    this.statement("UPDATE files SET size = ?, mtime = ? WHERE path = ?").run(size, mtime, path);
  }

  /** Replace everything known about one file, in one transaction. */
  put(path: string, hash: string, size: number, mtime: number, parsed: ParsedFile): void {
    this.db.exec("BEGIN");
    try {
      this.removeRows(path);
      const { lastInsertRowid } = this.statement("INSERT INTO files (path, hash, language, lines, size, mtime) VALUES (?, ?, ?, ?, ?, ?)")
        .run(path, hash, parsed.language, parsed.lines, size, mtime);
      const id = Number(lastInsertRowid);
      const symbol = this.statement("INSERT INTO symbols (file, name, kind, container, line, end_line, exported, signature, shape, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      for (const s of parsed.symbols) symbol.run(id, s.name, s.kind, s.container ?? null, s.line, s.endLine, s.exported ? 1 : 0, s.signature, s.shape, s.doc ?? null);
      const imp = this.statement("INSERT INTO imports (file, source, names, line, reexport) VALUES (?, ?, ?, ?, ?)");
      for (const i of parsed.imports) imp.run(id, i.source, i.names.join(","), i.line, i.reexport ? 1 : 0);
      const ref = this.statement("INSERT INTO refs (file, name, line, call) VALUES (?, ?, ?, ?)");
      for (const r of parsed.refs) ref.run(id, r.name, r.line, r.call ? 1 : 0);
      const alias = this.statement("INSERT INTO aliases (file, name, target, source, line) VALUES (?, ?, ?, ?, ?)");
      for (const a of parsed.aliases ?? []) alias.run(id, a.name, a.target, a.source ?? null, a.line);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  remove(path: string): void {
    this.db.exec("BEGIN");
    try {
      this.removeRows(path);
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  private removeRows(path: string): void {
    const row = this.file(path);
    if (!row) return;
    this.statement("DELETE FROM symbols WHERE file = ?").run(row.id);
    this.statement("DELETE FROM imports WHERE file = ?").run(row.id);
    this.statement("DELETE FROM refs WHERE file = ?").run(row.id);
    this.statement("DELETE FROM aliases WHERE file = ?").run(row.id);
    this.statement("DELETE FROM files WHERE id = ?").run(row.id);
  }

  symbolsIn(path: string): SymbolRow[] {
    return (this.statement(`
      SELECT f.path, s.name, s.kind, s.container, s.line, s.end_line AS endLine, s.exported, s.signature, s.shape, s.doc
      FROM symbols s JOIN files f ON f.id = s.file WHERE f.path = ? ORDER BY s.line, s.end_line DESC`).all(path) as unknown as RawSymbol[]).map(toSymbol);
  }

  symbolsNamed(name: string): SymbolRow[] {
    return (this.statement(`
      SELECT f.path, s.name, s.kind, s.container, s.line, s.end_line AS endLine, s.exported, s.signature, s.shape, s.doc
      FROM symbols s JOIN files f ON f.id = s.file WHERE s.name = ? ORDER BY s.exported DESC, f.path, s.line LIMIT 200`).all(name) as unknown as RawSymbol[]).map(toSymbol);
  }

  refsNamed(name: string, limit: number): RefRow[] {
    return (this.statement(`
      SELECT f.path, r.name, r.line, r.call FROM refs r JOIN files f ON f.id = r.file
      WHERE r.name = ? ORDER BY f.path, r.line LIMIT ?`).all(name, limit) as unknown as Array<{ path: string; name: string; line: number; call: number }>)
      .map((row) => ({ path: row.path, name: row.name, line: row.line, call: Boolean(row.call) }));
  }

  countRefs(name: string): { refs: number; files: number } {
    return this.statement("SELECT COUNT(*) AS refs, COUNT(DISTINCT file) AS files FROM refs WHERE name = ?").get(name) as unknown as { refs: number; files: number };
  }

  importsAll(): ImportRow[] {
    return (this.statement("SELECT f.path, i.source, i.names, i.line, i.reexport FROM imports i JOIN files f ON f.id = i.file").all() as unknown as Array<{ path: string; source: string; names: string; line: number; reexport: number }>)
      .map((row) => ({ path: row.path, source: row.source, names: row.names ? row.names.split(",") : [], line: row.line, reexport: Boolean(row.reexport) }));
  }

  /** Exported aliases named `name` (`export { x as name }` and the like), in any file; or those of one file. */
  aliasesNamed(name: string, path?: string): AliasRow[] {
    const rows = (path === undefined
      ? this.statement("SELECT f.path, a.name, a.target, a.source, a.line FROM aliases a JOIN files f ON f.id = a.file WHERE a.name = ? ORDER BY f.path, a.line LIMIT 50").all(name)
      : this.statement("SELECT f.path, a.name, a.target, a.source, a.line FROM aliases a JOIN files f ON f.id = a.file WHERE a.name = ? AND f.path = ? ORDER BY a.line").all(name, path)) as unknown as Array<{ path: string; name: string; target: string; source: string | null; line: number }>;
    return rows.map((row) => ({ path: row.path, name: row.name, target: row.target, line: row.line, ...(row.source !== null ? { source: row.source } : {}) }));
  }

  importsIn(path: string): ImportRow[] {
    return this.importsAll().filter((row) => row.path === path);
  }

  /**
   * Name-based edges between files: file A mentions an exported name that
   * file B defines. Names defined in many files say nothing about which one
   * is meant, so only names with at most `maxDefinitions` definitions count.
   */
  referenceEdges(maxDefinitions = 3): Array<{ from: string; to: string; weight: number }> {
    return this.statement(`
      WITH defs AS (
        SELECT s.name, s.file FROM symbols s
        WHERE s.exported = 1 AND s.container IS NULL AND length(s.name) > 2
          AND s.name IN (SELECT name FROM symbols WHERE exported = 1 AND container IS NULL GROUP BY name HAVING COUNT(DISTINCT file) <= ?)
      )
      SELECT fa.path AS "from", fb.path AS "to", COUNT(*) AS weight
      FROM refs r JOIN defs d ON d.name = r.name AND d.file != r.file
      JOIN files fa ON fa.id = r.file JOIN files fb ON fb.id = d.file
      GROUP BY r.file, d.file`).all(maxDefinitions) as unknown as Array<{ from: string; to: string; weight: number }>;
  }

  /** How often each exported top-level symbol of these files is mentioned in other files. */
  usage(paths: ReadonlyArray<string>): Map<string, number> {
    const counts = new Map<string, number>();
    if (!paths.length) return counts;
    const rows = this.db.prepare(`
      SELECT f.path, s.name, (SELECT COUNT(*) FROM refs r WHERE r.name = s.name AND r.file != s.file) AS uses
      FROM symbols s JOIN files f ON f.id = s.file
      WHERE f.path IN (${paths.map(() => "?").join(",")}) AND s.exported = 1`).all(...paths) as unknown as Array<{ path: string; name: string; uses: number }>;
    for (const row of rows) counts.set(`${row.path}\u0000${row.name}`, row.uses);
    return counts;
  }

  close(): void {
    try { this.db.close(); } catch { /* already closed */ }
  }
}

interface RawSymbol extends Omit<SymbolRow, "exported" | "container" | "doc"> {
  exported: number;
  container: string | null;
  doc: string | null;
}

function toSymbol(row: RawSymbol): SymbolRow {
  return {
    path: row.path, name: row.name, kind: row.kind, line: row.line, endLine: row.endLine,
    exported: Boolean(row.exported), signature: row.signature, shape: row.shape,
    ...(row.container ? { container: row.container } : {}),
    ...(row.doc ? { doc: row.doc } : {}),
  };
}
