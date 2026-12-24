/**
 * The structural index: definitions, imports, name-based references and
 * outlines for every source file the workbench lists, kept in SQLite and
 * brought up to date incrementally by content hash.
 *
 * Nothing here waits for a whole index. `warm` fills it in the background in
 * small slices; a query refreshes what changed within a time budget and parses
 * a file it needs on demand, so the first turn never waits on indexing.
 */
import { readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { hashContent, type HostWorkbench } from "../workbench.js";
import { IndexDb, type ImportRow, type RefRow, type SymbolRow } from "./db.js";
import { isIndexable, parseSource, type CodeSymbol, type ParsedFile, type SyntaxError } from "./parse.js";

export interface IndexStatus {
  /** Source files the workbench lists. */
  files: number;
  /** Of those, how many are indexed as they are on disk now. */
  indexed: number;
  complete: boolean;
}

export interface CallSite {
  path: string;
  line: number;
  /** `RefundService.create`, when the call is inside a symbol. */
  enclosing?: string;
}

export interface Callers {
  symbol: string;
  /** Call sites, or every mention for something that is not called (a type). */
  sites: CallSite[];
  total: number;
  files: number;
  /** "`createRefund` has 7 callers in 4 files" */
  summary: string;
  /** The index had not seen every file yet. */
  partial: boolean;
}

interface Known {
  hash: string;
  size: number;
  mtime: number;
}

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The innermost symbol whose range holds lines `line`..`endLine`, as `Container.name`. */
export function innermost(symbols: ReadonlyArray<CodeSymbol>, line: number, endLine = line): CodeSymbol | undefined {
  let best: CodeSymbol | undefined;
  for (const symbol of symbols) {
    if (symbol.line > line || symbol.endLine < endLine) continue;
    // A one-line field holding the range is less useful than the method around it only when it is wider.
    if (!best || symbol.endLine - symbol.line <= best.endLine - best.line) best = symbol;
  }
  return best;
}

export function qualified(symbol: Pick<CodeSymbol, "name" | "container">): string {
  return symbol.container ? `${symbol.container}.${symbol.name}` : symbol.name;
}

export class CodeIndex {
  readonly root: string;
  private db: Promise<IndexDb> | undefined;
  private opened: IndexDb | undefined;
  private known = new Map<string, Known>();
  private listed: string[] | undefined;
  private listedAt = 0;
  private stale = true;
  private queue: Promise<unknown> = Promise.resolve();
  private warming: Promise<void> | undefined;
  private closed = false;
  private lastStatus: IndexStatus = { files: 0, indexed: 0, complete: false };
  /** Bumped whenever indexed content changes, so derived data (the map's graph) knows when to recompute. */
  generation = 0;

  constructor(
    private readonly workbench: HostWorkbench,
    private readonly options: {
      /** How long a file listing is trusted before it is taken again. Default 3000 ms. */
      listTtlMs?: number;
      /** Where the database lives. Default the workbench's state directory. */
      stateDir?: string;
    } = {},
  ) {
    this.root = workbench.root;
  }

  private open(): Promise<IndexDb> {
    this.db ??= IndexDb.open(this.options.stateDir ?? this.workbench.stateDir, this.root).then((db) => {
      for (const row of db.files()) this.known.set(row.path, { hash: row.hash, size: row.size, mtime: row.mtime });
      this.opened = db;
      return db;
    });
    return this.db;
  }

  /** Something changed on disk: the next refresh lists and checks again. */
  invalidate(): void {
    this.stale = true;
  }

  status(): IndexStatus {
    return this.lastStatus;
  }

  /** Run one operation on the index at a time; a failure does not poison the queue. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private stat(path: string): { size: number; mtime: number } | undefined {
    try {
      // lstat: a link is not followed, so a tracked symlink cannot pull a file from outside the root into the index.
      const stat = lstatSync(join(this.root, path));
      return stat.isFile() ? { size: stat.size, mtime: stat.mtimeMs } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Index what changed, for at most `budgetMs`. Returns how far it got; call
   * again to continue.
   */
  refresh(budgetMs = 1500): Promise<IndexStatus> {
    return this.serial(() => this.refreshNow(budgetMs));
  }

  private async refreshNow(budgetMs: number): Promise<IndexStatus> {
    const started = Date.now();
    const db = await this.open();
    if (this.closed) return this.lastStatus;
    const ttl = this.options.listTtlMs ?? 3000;
    if (!this.listed || this.stale || Date.now() - this.listedAt > ttl) {
      this.listed = (await this.workbench.listFiles()).filter(isIndexable);
      this.listedAt = Date.now();
      this.stale = false;
      const present = new Set(this.listed);
      for (const path of [...this.known.keys()]) {
        if (!present.has(path)) { db.remove(path); this.known.delete(path); this.generation++; }
      }
    }
    let indexed = 0;
    let sliceStart = Date.now();
    for (const path of this.listed) {
      const stat = this.stat(path);
      const known = this.known.get(path);
      if (known && stat && known.size === stat.size && known.mtime === stat.mtime) { indexed++; continue; }
      if (Date.now() - started > budgetMs || this.closed) continue;
      if (!stat) continue;
      await this.indexOne(db, path, stat);
      indexed++;
      // Parsing is synchronous: give the event loop a turn every few dozen milliseconds.
      if (Date.now() - sliceStart > 30) { await yieldToLoop(); sliceStart = Date.now(); }
    }
    this.lastStatus = { files: this.listed.length, indexed, complete: indexed >= this.listed.length };
    return this.lastStatus;
  }

  private async indexOne(db: IndexDb, path: string, stat: { size: number; mtime: number }): Promise<ParsedFile | undefined> {
    let text: string;
    try {
      text = readFileSync(join(this.root, path), "utf8");
    } catch {
      return undefined;
    }
    const hash = hashContent(text);
    const known = this.known.get(path);
    if (known?.hash === hash) {
      db.touch(path, stat.size, stat.mtime);
      this.known.set(path, { hash, ...stat });
      return undefined;
    }
    const parsed = await parseSource(path, text) ?? { language: "typescript" as const, lines: text.split("\n").length, symbols: [], imports: [], refs: [], errors: [] };
    if (this.closed) return parsed;
    db.put(path, hash, stat.size, stat.mtime, parsed);
    this.generation++;
    this.known.set(path, { hash, ...stat });
    return parsed;
  }

  /**
   * Fill the index in the background, in slices, until it is complete. Safe
   * to call more than once; never awaited by a turn.
   */
  warm(sliceMs = 200): Promise<void> {
    this.warming ??= (async () => {
      try {
        for (;;) {
          if (this.closed) return;
          const status = await this.refresh(sliceMs);
          if (status.complete || this.closed) return;
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
        }
      } catch {
        // A background failure leaves queries to parse on demand.
      } finally {
        this.warming = undefined;
      }
    })();
    return this.warming;
  }

  /**
   * Make one file current in the index, parsing it now if it is new or
   * changed. Undefined when it is not a source file the index knows.
   */
  async ensure(path: string): Promise<boolean> {
    if (!isIndexable(path)) return false;
    return this.serial(async () => {
      const db = await this.open();
      const stat = this.stat(path);
      if (!stat) return false;
      const known = this.known.get(path);
      if (!known || known.size !== stat.size || known.mtime !== stat.mtime) await this.indexOne(db, path, stat);
      return this.known.has(path);
    });
  }

  async outline(path: string): Promise<SymbolRow[] | undefined> {
    if (!(await this.ensure(path))) return undefined;
    return (await this.open()).symbolsIn(path);
  }

  async imports(path: string): Promise<ImportRow[]> {
    if (!(await this.ensure(path))) return [];
    return (await this.open()).importsIn(path);
  }

  /** Syntax errors in a file, parsed now. */
  async syntaxErrors(path: string): Promise<SyntaxError[] | undefined> {
    if (!isIndexable(path)) return undefined;
    let text: string;
    try { text = readFileSync(join(this.root, path), "utf8"); } catch { return undefined; }
    return (await parseSource(path, text))?.errors;
  }

  /** `RefundService.create` for a line (or range) of a file, when one holds it. */
  async enclosingSymbol(path: string, line: number, endLine = line): Promise<string | undefined> {
    const symbols = await this.outline(path);
    const found = symbols && innermost(symbols, line, endLine);
    return found ? qualified(found) : undefined;
  }

  async definitions(name: string, budgetMs = 1500): Promise<{ symbols: SymbolRow[]; partial: boolean }> {
    const status = await this.refresh(budgetMs);
    const db = await this.open();
    const bare = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    const container = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : undefined;
    let symbols = db.symbolsNamed(bare);
    if (container) {
      const narrowed = symbols.filter((symbol) => symbol.container === container || symbol.container?.endsWith(`.${container}`));
      if (narrowed.length) symbols = narrowed;
    }
    return { symbols, partial: !status.complete };
  }

  async references(name: string, limit = 400, budgetMs = 1500): Promise<{ refs: RefRow[]; total: number; files: number; partial: boolean }> {
    const status = await this.refresh(budgetMs);
    const db = await this.open();
    const bare = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    const counts = db.countRefs(bare);
    return { refs: db.refsNamed(bare, limit), total: counts.refs, files: counts.files, partial: !status.complete };
  }

  /**
   * Where a symbol is called (or, for a type, mentioned), from the index:
   * name-based, so a different symbol with the same name counts too.
   */
  async callersOf(symbol: string, options: { exclude?: string; budgetMs?: number; limit?: number } = {}): Promise<Callers> {
    const bare = symbol.includes(".") ? symbol.slice(symbol.lastIndexOf(".") + 1) : symbol;
    const { symbols: definitions, partial: defsPartial } = await this.definitions(symbol, options.budgetMs);
    const callable = !definitions.length || definitions.some((definition) => /function|method|macro/.test(definition.kind));
    const { refs, partial } = await this.references(bare, 5000, options.budgetMs);
    const definedAt = new Set(definitions.map((definition) => `${definition.path}:${definition.line}`));
    const db = await this.open();
    const importLines = new Set<string>();
    for (const path of new Set(refs.map((ref) => ref.path))) for (const row of db.importsIn(path)) importLines.add(`${row.path}:${row.line}`);
    const kept = refs.filter((ref) => {
      const at = `${ref.path}:${ref.line}`;
      if (definedAt.has(at) || importLines.has(at)) return false;
      if (options.exclude && ref.path === options.exclude) return false;
      return callable ? ref.call : true;
    });
    const outlines = new Map<string, SymbolRow[]>();
    const sites: CallSite[] = [];
    for (const ref of kept.slice(0, options.limit ?? 50)) {
      let symbols = outlines.get(ref.path);
      if (!symbols) { symbols = db.symbolsIn(ref.path); outlines.set(ref.path, symbols); }
      const around = innermost(symbols, ref.line);
      sites.push({ path: ref.path, line: ref.line, ...(around ? { enclosing: qualified(around) } : {}) });
    }
    const files = new Set(kept.map((ref) => ref.path)).size;
    const noun = callable ? (kept.length === 1 ? "caller" : "callers") : (kept.length === 1 ? "reference" : "references");
    return {
      symbol: bare, sites, total: kept.length, files, partial: partial || defsPartial,
      summary: `\`${bare}\` has ${kept.length} ${noun} in ${files} file${files === 1 ? "" : "s"}${options.exclude ? ` besides ${options.exclude}` : ""}`,
    };
  }

  /** The database after `database()` or any query has opened it. */
  databaseNow(): IndexDb {
    if (!this.opened) throw new Error("The code index is not open yet.");
    return this.opened;
  }

  /** The database, once open, for the repo map. */
  async database(): Promise<IndexDb> {
    return this.open();
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.queue.catch(() => undefined);
    if (this.db) (await this.db.catch(() => undefined))?.close();
  }
}
