/**
 * glove-sql — a zero-dependency, pure-JS Postgres-subset SQL engine.
 *
 * An in-memory store whose tables are *constructed at runtime* from whatever data
 * is ingested (no fixed schema), driven by a small SQL engine — tokenizer +
 * recursive-descent parser + evaluator. It speaks a *defined Postgres subset*:
 *
 *   - DDL:   CREATE TABLE [IF NOT EXISTS] / CREATE TABLE … AS <select> /
 *            DROP TABLE [IF EXISTS] … [CASCADE]
 *   - DML:   INSERT … VALUES (…), (…)  ·  DELETE … [WHERE …]   (with $n params)
 *   - Query: SELECT [DISTINCT] … FROM (table | subquery | information_schema.columns)
 *            [INNER|LEFT|RIGHT|FULL|CROSS JOIN … ON …] [WHERE] [GROUP BY] [HAVING]
 *            [ORDER BY] [LIMIT] [OFFSET], WITH (CTEs), set ops (UNION/EXCEPT/INTERSECT),
 *            subqueries (scalar / IN / EXISTS, correlated), CASE, BETWEEN, FILTER,
 *            window functions (ROW_NUMBER / RANK / aggregate OVER / LAG / LEAD),
 *            a library of scalar functions, jsonb -> / ->>, and CAST / ::type.
 *
 * Anything outside the subset throws a clear error rather than silently
 * mis-answering. The whole store serialises to bytes via {@link MemoryBackend.dump}
 * and is reconstructed via {@link MemoryBackend.create}`({ load })` — "computation
 * as a value" with none of a real database's data-dir overhead.
 */

/**
 * The result of a query: rows plus the output field names, in order.
 * (Postgres returns far more field metadata; callers typically only need names.)
 */
export interface SqlResult {
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeID?: number }[];
}

/**
 * The minimal contract an embedded SQL engine exposes. {@link MemoryBackend} is
 * the zero-dependency pure-JS implementation; a consumer can also bring its own
 * backend (e.g. real Postgres / SQLite / PGlite) that speaks the same subset.
 */
export interface SqlBackend {
  /** Run a parameterised query (`$1`, `$2`, … placeholders). */
  query(sql: string, params?: unknown[]): Promise<SqlResult>;
  /** Run one or more statements with no result rows (DDL / batched DML). */
  exec(sql: string): Promise<void>;
  /** Serialise the entire backing state to bytes — "computation as a value". */
  dump(): Promise<Uint8Array>;
  /** Release any resources. */
  close(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Catalog
// ─────────────────────────────────────────────────────────────────────────────

/** A stored column: its name and its Postgres-dialect type string. */
interface CatColumn {
  name: string;
  /** Postgres type as it appears in `information_schema` (e.g. `"bigint"`). */
  type: string;
  /** A default expression to apply when the column is omitted from an INSERT. */
  default?: Expr;
}

interface CatTable {
  name: string;
  columns: CatColumn[];
  rows: Record<string, unknown>[];
}

interface SerializedState {
  v: 1;
  clock: number;
  tables: Array<{ name: string; columns: CatColumn[]; rows: Record<string, unknown>[] }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tokenizer
// ─────────────────────────────────────────────────────────────────────────────

type TokType = "ident" | "string" | "number" | "param" | "op" | "punct" | "eof";

interface Token {
  type: TokType;
  /** Raw text for op/punct; value for string/number; identifier text for ident. */
  value: string;
  /** True for double-quoted identifiers (case preserved, never a keyword). */
  quoted?: boolean;
  /** 1-based index for `$n` params. */
  paramIndex?: number;
  /** For a `:name` parameter: its name, and where in the SQL it stands. */
  named?: { name: string; start: number; end: number };
}

interface TokenizeOptions {
  /** Refuse a string, name or comment that never ends, and a number that isn't one. By default they are read as far as they go. */
  strict?: boolean;
  /** Read `:name` as a parameter. */
  named?: boolean;
}

const MULTI_OPS = ["->>", "->", "::", "<=", ">=", "<>", "!=", "||", "!~*", "!~", "~*"];
const SINGLE = new Set(["(", ")", ",", ".", "*", "+", "-", "/", "%", "=", "<", ">", ";", "~"]);

function tokenize(sql: string, options: TokenizeOptions = {}): Token[] {
  const toks: Token[] = [];
  let i = 0;
  const n = sql.length;
  const mustEnd = (ended: boolean, what: string, start: number): void => {
    if (options.strict && !ended) throw new Error(`MemoryBackend: the ${what} that starts at ${start} in SQL never ends`);
  };
  while (i < n) {
    const c = sql[i];
    // whitespace
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
      i++;
      continue;
    }
    // line comment
    if (c === "-" && sql[i + 1] === "-") {
      while (i < n && sql[i] !== "\n") i++;
      continue;
    }
    // block comment
    if (c === "/" && sql[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      mustEnd(i < n, "comment", start);
      i += 2;
      continue;
    }
    // named parameter
    if (options.named && c === ":" && /[A-Za-z_]/.test(sql[i + 1] ?? "")) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      toks.push({ type: "param", value: sql.slice(i, j), named: { name: sql.slice(i + 1, j), start: i, end: j } });
      i = j;
      continue;
    }
    // string literal
    if (c === "'") {
      const start = i;
      let ended = false;
      i++;
      let s = "";
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          ended = true;
          i++;
          break;
        }
        s += sql[i++];
      }
      mustEnd(ended, "string", start);
      toks.push({ type: "string", value: s });
      continue;
    }
    // quoted identifier
    if (c === '"') {
      const start = i;
      let ended = false;
      i++;
      let s = "";
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          ended = true;
          i++;
          break;
        }
        s += sql[i++];
      }
      mustEnd(ended, "quoted name", start);
      toks.push({ type: "ident", value: s, quoted: true });
      continue;
    }
    // param $n
    if (c === "$" && /[0-9]/.test(sql[i + 1] ?? "")) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      toks.push({ type: "param", value: sql.slice(i, j), paramIndex: Number(sql.slice(i + 1, j)) });
      i = j;
      continue;
    }
    // number
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      let j = i;
      while (j < n && /[0-9.]/.test(sql[j])) j++;
      if (sql[j] === "e" || sql[j] === "E") {
        j++;
        if (sql[j] === "+" || sql[j] === "-") j++;
        while (j < n && /[0-9]/.test(sql[j])) j++;
      }
      if (options.strict && !Number.isFinite(Number(sql.slice(i, j)))) {
        throw new Error(`MemoryBackend: "${sql.slice(i, j)}" at ${i} in SQL is not a number`);
      }
      toks.push({ type: "number", value: sql.slice(i, j) });
      i = j;
      continue;
    }
    // word (identifier or keyword)
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      toks.push({ type: "ident", value: sql.slice(i, j) });
      i = j;
      continue;
    }
    // multi-char operators
    let matched = false;
    for (const op of MULTI_OPS) {
      if (sql.startsWith(op, i)) {
        toks.push({ type: "op", value: op });
        i += op.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    // single-char op / punct
    if (SINGLE.has(c)) {
      toks.push({ type: c === "(" || c === ")" || c === "," || c === "." ? "punct" : "op", value: c });
      i++;
      continue;
    }
    throw new Error(`MemoryBackend: unexpected character '${c}' at ${i} in SQL`);
  }
  toks.push({ type: "eof", value: "" });
  return toks;
}

// ─────────────────────────────────────────────────────────────────────────────
// AST
// ─────────────────────────────────────────────────────────────────────────────

type Expr =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "null" }
  | { k: "param"; i: number }
  | { k: "star" }
  | { k: "col"; table?: string; name: string }
  | { k: "func"; name: string; args: Expr[]; star?: boolean; filter?: Expr; over?: WindowSpec; distinct?: boolean }
  | { k: "unary"; op: string; e: Expr }
  | { k: "not"; e: Expr }
  | { k: "binary"; op: string; l: Expr; r: Expr }
  | { k: "is"; e: Expr; negated: boolean }
  | { k: "in"; e: Expr; list?: Expr[]; sub?: SelectStmt; negated: boolean }
  | { k: "between"; e: Expr; lo: Expr; hi: Expr; negated: boolean }
  /** `text` is the literal as it was written, for a check that all of it was understood. */
  | { k: "interval"; months: number; ms: number; text?: string }
  | { k: "case"; operand?: Expr; whens: Array<{ when: Expr; then: Expr }>; els?: Expr }
  | { k: "subquery"; select: SelectStmt }
  | { k: "exists"; select: SelectStmt }
  | { k: "cast"; e: Expr; type: string }
  | { k: "json"; op: "->" | "->>"; l: Expr; r: Expr };

interface SelectItem {
  /** `*` (all aliases) */
  star?: boolean;
  /** `alias.*` */
  starQualifier?: string;
  expr?: Expr;
  alias?: string;
}

type FromItem =
  | { kind: "table"; name: string; alias: string }
  | { kind: "subquery"; select: SelectStmt; alias: string }
  | { kind: "infoschema"; which: "columns" | "tables"; alias: string };

interface JoinClause {
  type: "inner" | "left" | "right" | "full" | "cross";
  item: FromItem;
  on?: Expr;
}

interface OrderKey {
  expr: Expr;
  dir: "asc" | "desc";
  /** Set when the query says where NULLs go and that isn't where the engine puts them, for a check to refuse. */
  misplacedNulls?: "FIRST" | "LAST";
}

/** `OVER (PARTITION BY … ORDER BY …)` — the window a window-function evaluates within. */
interface WindowSpec {
  partitionBy: Expr[];
  orderBy: OrderKey[];
}

type SetOp = "union" | "unionAll" | "intersect" | "except";

interface SelectStmt {
  k: "select";
  with?: Array<{ name: string; select: SelectStmt }>;
  distinct: boolean;
  /** `DISTINCT ON (exprs)` — keep the first row per key (in ORDER BY order). */
  distinctOn?: Expr[];
  items: SelectItem[];
  from?: FromItem;
  joins: JoinClause[];
  where?: Expr;
  groupBy: Expr[];
  having?: Expr;
  /** UNION/EXCEPT/INTERSECT branches; ORDER BY/LIMIT/OFFSET apply to the combined result. */
  /** `all` is set for INTERSECT ALL and EXCEPT ALL, which the engine answers without the ALL, for a check to refuse. */
  setOps?: Array<{ op: SetOp; select: SelectStmt; all?: true }>;
  orderBy: OrderKey[];
  limit?: number;
  offset?: number;
  /** The number of the parameter in `LIMIT $n` / `OFFSET $n`, when the count isn't written in the query. */
  limitParam?: number;
  offsetParam?: number;
}

interface CreateTableStmt {
  k: "createTable";
  name: string;
  ifNotExists: boolean;
  columns: CatColumn[];
  asSelect?: SelectStmt;
}

interface DropTableStmt {
  k: "dropTable";
  name: string;
  ifExists: boolean;
}

interface OnConflict {
  /** Conflict target columns (`ON CONFLICT (a, b)`); undefined = bare ON CONFLICT. */
  target?: string[];
  action: "nothing" | "update";
  /** SET assignments for DO UPDATE (may reference `excluded.<col>`). */
  set?: Array<{ col: string; value: Expr }>;
}

interface InsertStmt {
  k: "insert";
  table: string;
  columns?: string[];
  rows: Expr[][];
  /** `INSERT INTO t (..) SELECT ..` — the source query (mutually exclusive with `rows`). */
  asSelect?: SelectStmt;
  /** `RETURNING <items>` — project the inserted rows. */
  returning?: SelectItem[];
  /** `ON CONFLICT [(cols)] DO NOTHING | DO UPDATE SET …` upsert. */
  onConflict?: OnConflict;
}

interface DeleteStmt {
  k: "delete";
  table: string;
  where?: Expr;
  returning?: SelectItem[];
  /** Leading `WITH …` clauses, referenced by WHERE subqueries. */
  with?: SelectStmt["with"];
}

interface UpdateStmt {
  k: "update";
  table: string;
  set: Array<{ col: string; value: Expr }>;
  where?: Expr;
  returning?: SelectItem[];
  /** Leading `WITH …` clauses, referenced by SET/WHERE subqueries. */
  with?: SelectStmt["with"];
}

/** Transaction control. The MemoryBackend treats these as no-ops (it is
 *  auto-commit / non-transactional); a higher layer — e.g. the glove-scratchpad
 *  database emulator — interprets them to stage and gate side effects. */
interface BeginStmt {
  k: "begin";
}
interface CommitStmt {
  k: "commit";
}
interface RollbackStmt {
  k: "rollback";
}

/** `EXPLAIN <stmt>` — wraps the statement whose plan is requested. */
interface ExplainStmt {
  k: "explain";
  statement: Stmt;
}

type Stmt =
  | SelectStmt
  | CreateTableStmt
  | DropTableStmt
  | InsertStmt
  | DeleteStmt
  | UpdateStmt
  | BeginStmt
  | CommitStmt
  | RollbackStmt
  | ExplainStmt;

export type {
  Stmt,
  SelectStmt,
  CreateTableStmt,
  DropTableStmt,
  InsertStmt,
  DeleteStmt,
  UpdateStmt,
  BeginStmt,
  CommitStmt,
  RollbackStmt,
  ExplainStmt,
  Expr,
  FromItem,
  SelectItem,
  JoinClause,
};

// ─────────────────────────────────────────────────────────────────────────────
// Parser
// ─────────────────────────────────────────────────────────────────────────────

const AGG_FUNCS = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "string_agg",
  "array_agg",
  "json_agg",
  "jsonb_agg",
  "bool_or",
  "bool_and",
]);

/** Every scalar function the engine has, with the fewest and the most arguments it takes. */
const SCALAR_FUNCS = new Map<string, readonly [number, number]>([
  ["now", [0, 0]], ["current_timestamp", [0, 0]], ["current_time", [0, 0]], ["current_date", [0, 0]],
  ["current_user", [0, 0]], ["session_user", [0, 0]], ["current_schema", [0, 0]],
  ["date_trunc", [2, 2]], ["date_part", [2, 2]], ["extract", [2, 2]], ["make_date", [3, 3]], ["to_char", [2, 2]],
  ["coalesce", [1, Infinity]], ["nullif", [2, 2]], ["greatest", [1, Infinity]], ["least", [1, Infinity]],
  ["abs", [1, 1]], ["round", [1, 2]], ["trunc", [1, 2]], ["floor", [1, 1]], ["ceil", [1, 1]], ["ceiling", [1, 1]],
  ["sign", [1, 1]], ["sqrt", [1, 1]], ["power", [2, 2]], ["pow", [2, 2]], ["mod", [2, 2]],
  ["lower", [1, 1]], ["upper", [1, 1]], ["initcap", [1, 1]], ["reverse", [1, 1]],
  ["length", [1, 1]], ["char_length", [1, 1]], ["character_length", [1, 1]],
  ["concat", [1, Infinity]], ["concat_ws", [2, Infinity]],
  ["trim", [1, 2]], ["btrim", [1, 2]], ["ltrim", [1, 2]], ["rtrim", [1, 2]],
  ["substr", [2, 3]], ["substring", [2, 3]], ["left", [2, 2]], ["right", [2, 2]], ["split_part", [3, 3]],
  ["replace", [3, 3]], ["regexp_replace", [3, 4]], ["strpos", [2, 2]], ["position", [2, 2]],
  ["repeat", [2, 2]], ["lpad", [2, 3]], ["rpad", [2, 3]],
]);

/** Of those, the ones that work on text. */
const TEXT_FUNCS = new Set([
  "lower", "upper", "initcap", "reverse", "length", "char_length", "character_length", "concat", "concat_ws",
  "trim", "btrim", "ltrim", "rtrim", "substr", "substring", "left", "right", "split_part",
  "replace", "regexp_replace", "strpos", "position", "repeat", "lpad", "rpad",
]);

/** Every function that is only for a window, and the arguments it takes. Any aggregate can have a window too. */
const WINDOW_FUNCS = new Map<string, readonly [number, number]>([
  ["row_number", [0, 0]], ["rank", [0, 0]], ["dense_rank", [0, 0]],
  ["lag", [1, 3]], ["lead", [1, 3]], ["first_value", [1, 1]],
]);

const WINDOW_OVER_GROUPS =
  "MemoryBackend: window functions over a GROUP BY result are not supported — " +
  "wrap the aggregate in a subquery and apply the window outside it";

/** The types a cast can go to. The engine leaves a value as it is for any other. */
const CAST_TYPES = new Set([
  "text", "varchar", "char", "int", "integer", "bigint", "smallint", "numeric", "decimal", "real", "float",
  "double", "double precision", "boolean", "bool", "json", "jsonb", "date", "timestamp", "timestamptz",
]);

/** The parts of a date that `date_trunc` and `date_part` know. */
const DATE_FIELDS = {
  date_trunc: ["year", "month", "day", "hour", "minute"],
  date_part: ["year", "month", "day", "hour", "minute", "second", "dow", "quarter"],
} as const;

const unsupportedFunction = (name: string): Error => new Error(`MemoryBackend: unsupported function '${name}()'`);
const unsupportedField = (name: keyof typeof DATE_FIELDS, field: string): Error =>
  new Error(`MemoryBackend: ${name} does not support field "${field}" (use ${DATE_FIELDS[name].join("|")})`);

class Parser {
  private pos = 0;
  constructor(private readonly toks: Token[]) {}

  private peek(o = 0): Token {
    return this.toks[this.pos + o] ?? { type: "eof", value: "" };
  }
  private next(): Token {
    return this.toks[this.pos++] ?? { type: "eof", value: "" };
  }
  /** Match a keyword (case-insensitive, unquoted identifier) without consuming. */
  private isKw(kw: string, o = 0): boolean {
    const t = this.peek(o);
    return t.type === "ident" && !t.quoted && t.value.toLowerCase() === kw;
  }
  private acceptKw(kw: string): boolean {
    if (this.isKw(kw)) {
      this.pos++;
      return true;
    }
    return false;
  }
  private expectKw(kw: string): void {
    if (!this.acceptKw(kw)) throw this.err(`expected '${kw.toUpperCase()}'`);
  }
  private isOp(v: string, o = 0): boolean {
    const t = this.peek(o);
    return (t.type === "op" || t.type === "punct") && t.value === v;
  }
  private acceptOp(v: string): boolean {
    if (this.isOp(v)) {
      this.pos++;
      return true;
    }
    return false;
  }
  private expectOp(v: string): void {
    if (!this.acceptOp(v)) throw this.err(`expected '${v}'`);
  }
  private err(msg: string): Error {
    const t = this.peek();
    return new Error(`MemoryBackend SQL parse error: ${msg} (near '${t.value || "<eof>"}')`);
  }

  parseStatement(): Stmt {
    if (this.isKw("with")) {
      // Data-modifying CTE readers: `WITH x AS (…) INSERT/UPDATE/DELETE …`.
      const withs = this.parseWithClauses();
      if (this.isKw("insert")) {
        const s = this.parseInsert();
        // Attach to the source query; a VALUES insert can't reference the CTEs
        // (Postgres allows the unused clause, so we accept and drop it too).
        if (s.asSelect) s.asSelect.with = [...withs, ...(s.asSelect.with ?? [])];
        return s;
      }
      if (this.isKw("update")) {
        const s = this.parseUpdate();
        s.with = withs;
        return s;
      }
      if (this.isKw("delete")) {
        const s = this.parseDelete();
        s.with = withs;
        return s;
      }
      const s = this.parseSelect();
      s.with = [...withs, ...(s.with ?? [])];
      return s;
    }
    if (this.isKw("select")) return this.parseSelect();
    if (this.isKw("create")) return this.parseCreate();
    if (this.isKw("drop")) return this.parseDrop();
    if (this.isKw("insert")) return this.parseInsert();
    if (this.isKw("delete")) return this.parseDelete();
    if (this.isKw("update")) return this.parseUpdate();
    if (this.isKw("explain")) return this.parseExplain();
    // Transaction control — `BEGIN | START TRANSACTION`, `COMMIT | END`, `ROLLBACK | ABORT`.
    if (this.isKw("begin") || this.isKw("start")) {
      this.next();
      this.acceptKw("transaction");
      this.acceptKw("work");
      return { k: "begin" };
    }
    if (this.isKw("commit") || this.isKw("end")) {
      this.next();
      this.acceptKw("transaction");
      this.acceptKw("work");
      return { k: "commit" };
    }
    if (this.isKw("rollback") || this.isKw("abort")) {
      this.next();
      this.acceptKw("transaction");
      this.acceptKw("work");
      return { k: "rollback" };
    }
    throw this.err("unsupported statement");
  }

  // ── EXPLAIN ───────────────────────────────────────────────────────────────
  private parseExplain(): ExplainStmt {
    this.expectKw("explain");
    // Accept & ignore the common option words / option list, e.g. EXPLAIN ANALYZE,
    // EXPLAIN (FORMAT JSON) — the plan is computed by the interpreter, not the engine.
    this.acceptKw("analyze");
    this.acceptKw("verbose");
    if (this.isOp("(")) this.skipParens();
    return { k: "explain", statement: this.parseStatement() };
  }

  atEnd(): boolean {
    return this.peek().type === "eof";
  }

  /** The next unconsumed token (for diagnostics). */
  peekToken(): Token {
    return this.peek();
  }

  // ── identifiers ───────────────────────────────────────────────────────────
  private ident(): string {
    const t = this.peek();
    if (t.type !== "ident") throw this.err("expected identifier");
    this.pos++;
    return t.value;
  }

  // ── CREATE ──────────────────────────────────────────────────────────────
  private parseCreate(): CreateTableStmt {
    this.expectKw("create");
    this.expectKw("table");
    const ifNotExists = this.acceptKw("if") ? (this.expectKw("not"), this.expectKw("exists"), true) : false;
    const name = this.ident();
    if (this.acceptKw("as")) {
      const select = this.parseSelect();
      return { k: "createTable", name, ifNotExists, columns: [], asSelect: select };
    }
    this.expectOp("(");
    const columns: CatColumn[] = [];
    do {
      // Could be a table-level constraint (PRIMARY KEY (...), FOREIGN KEY ...) — skip those.
      if (this.isKw("primary") || this.isKw("foreign") || this.isKw("unique") || this.isKw("constraint") || this.isKw("check")) {
        this.skipBalancedUntilColumnBoundary();
      } else {
        columns.push(this.parseColumnDef());
      }
    } while (this.acceptOp(","));
    this.expectOp(")");
    return { k: "createTable", name, ifNotExists, columns };
  }

  private parseColumnDef(): CatColumn {
    const name = this.ident();
    // type: one or more bare words until a constraint keyword / comma / close paren
    const typeWords: string[] = [];
    while (
      this.peek().type === "ident" &&
      !this.isConstraintKw() &&
      !this.isOp(",") &&
      !this.isOp(")")
    ) {
      typeWords.push(this.next().value);
      // some types carry a parenthesised size, e.g. varchar(255) — consume & ignore
      if (this.isOp("(")) this.skipParens();
    }
    const type = typeWords.join(" ").toLowerCase() || "text";
    let def: Expr | undefined;
    // constraints until a top-level comma or the closing paren
    while (!this.isOp(",") && !this.isOp(")") && this.peek().type !== "eof") {
      if (this.acceptKw("default")) {
        def = this.parseExpr();
        continue;
      }
      if (this.acceptKw("references")) {
        this.ident();
        if (this.isOp("(")) this.skipParens();
        continue;
      }
      if (this.acceptKw("check")) {
        if (this.isOp("(")) this.skipParens();
        continue;
      }
      // primary key / not null / unique / null — consume one token
      this.next();
    }
    return { name, type, default: def };
  }

  private isConstraintKw(): boolean {
    return (
      this.isKw("primary") ||
      this.isKw("not") ||
      this.isKw("null") ||
      this.isKw("default") ||
      this.isKw("references") ||
      this.isKw("unique") ||
      this.isKw("check") ||
      this.isKw("constraint")
    );
  }

  private skipParens(): void {
    this.expectOp("(");
    let depth = 1;
    while (depth > 0 && this.peek().type !== "eof") {
      if (this.isOp("(")) depth++;
      else if (this.isOp(")")) depth--;
      this.pos++;
    }
  }

  private skipBalancedUntilColumnBoundary(): void {
    let depth = 0;
    while (this.peek().type !== "eof") {
      if (this.isOp("(")) depth++;
      else if (this.isOp(")")) {
        if (depth === 0) break;
        depth--;
      } else if (this.isOp(",") && depth === 0) break;
      this.pos++;
    }
  }

  // ── DROP ────────────────────────────────────────────────────────────────
  private parseDrop(): DropTableStmt {
    this.expectKw("drop");
    this.expectKw("table");
    const ifExists = this.acceptKw("if") ? (this.expectKw("exists"), true) : false;
    const name = this.ident();
    this.acceptKw("cascade");
    this.acceptKw("restrict");
    return { k: "dropTable", name, ifExists };
  }

  // ── INSERT ──────────────────────────────────────────────────────────────
  private parseInsert(): InsertStmt {
    this.expectKw("insert");
    this.expectKw("into");
    const table = this.ident();
    let columns: string[] | undefined;
    if (this.isOp("(")) {
      this.expectOp("(");
      columns = [];
      do {
        columns.push(this.ident());
      } while (this.acceptOp(","));
      this.expectOp(")");
    }
    // INSERT … SELECT / INSERT … WITH … SELECT — the source is a query.
    if (this.isKw("select") || this.isKw("with")) {
      const asSelect = this.parseSelect();
      const onConflict = this.parseOnConflict();
      return { k: "insert", table, columns, rows: [], asSelect, onConflict, returning: this.parseReturning() };
    }
    this.expectKw("values");
    const rows: Expr[][] = [];
    do {
      this.expectOp("(");
      const row: Expr[] = [];
      if (!this.isOp(")")) {
        do {
          row.push(this.parseExpr());
        } while (this.acceptOp(","));
      }
      this.expectOp(")");
      rows.push(row);
    } while (this.acceptOp(","));
    const onConflict = this.parseOnConflict();
    return { k: "insert", table, columns, rows, onConflict, returning: this.parseReturning() };
  }

  /** `ON CONFLICT [(cols)] DO NOTHING | DO UPDATE SET …` — undefined if absent. */
  private parseOnConflict(): OnConflict | undefined {
    if (!this.isKw("on") || !this.isKw("conflict", 1)) return undefined;
    this.pos += 2; // on conflict
    let target: string[] | undefined;
    if (this.acceptOp("(")) {
      target = [];
      do {
        target.push(this.ident());
      } while (this.acceptOp(","));
      this.expectOp(")");
    }
    this.expectKw("do");
    if (this.acceptKw("nothing")) return { target, action: "nothing" };
    this.expectKw("update");
    this.expectKw("set");
    const set: Array<{ col: string; value: Expr }> = [];
    do {
      const col = this.ident();
      this.expectOp("=");
      set.push({ col, value: this.parseExpr() });
    } while (this.acceptOp(","));
    return { target, action: "update", set };
  }

  /** `RETURNING <select-list>` — undefined if absent. */
  private parseReturning(): SelectItem[] | undefined {
    if (!this.acceptKw("returning")) return undefined;
    const items: SelectItem[] = [];
    do {
      items.push(this.parseSelectItem());
    } while (this.acceptOp(","));
    return items;
  }

  // ── UPDATE ────────────────────────────────────────────────────────────────
  private parseUpdate(): UpdateStmt {
    this.expectKw("update");
    const table = this.ident();
    this.expectKw("set");
    const set: Array<{ col: string; value: Expr }> = [];
    do {
      const col = this.ident();
      this.expectOp("=");
      const value = this.parseExpr();
      set.push({ col, value });
    } while (this.acceptOp(","));
    let where: Expr | undefined;
    if (this.acceptKw("where")) where = this.parseExpr();
    return { k: "update", table, set, where, returning: this.parseReturning() };
  }

  // ── DELETE ──────────────────────────────────────────────────────────────
  private parseDelete(): DeleteStmt {
    this.expectKw("delete");
    this.expectKw("from");
    const table = this.ident();
    let where: Expr | undefined;
    if (this.acceptKw("where")) where = this.parseExpr();
    return { k: "delete", table, where, returning: this.parseReturning() };
  }

  // ── SELECT ──────────────────────────────────────────────────────────────
  /** NULLS FIRST or LAST is read and has no effect: NULLs come last going up and first going down, as Postgres has it by default. */
  private parseNulls(dir: "asc" | "desc"): Pick<OrderKey, "misplacedNulls"> {
    if (!this.acceptKw("nulls")) return {};
    const place = this.acceptKw("first") ? "FIRST" : this.acceptKw("last") ? "LAST" : undefined;
    return place && place !== (dir === "asc" ? "LAST" : "FIRST") ? { misplacedNulls: place } : {};
  }

  private parseSelect(): SelectStmt {
    const stmt = this.parseSelectCore();
    // Set operations — the right side is a core; ORDER BY/LIMIT bind to the whole.
    while (this.isKw("union") || this.isKw("except") || this.isKw("intersect")) {
      const kw = this.next().value.toLowerCase();
      const all = this.acceptKw("all");
      const op: SetOp =
        kw === "union" ? (all ? "unionAll" : "union") : kw === "except" ? "except" : "intersect";
      (stmt.setOps ??= []).push({ op, select: this.parseSelectCore(), ...(all && kw !== "union" ? { all } : {}) });
    }
    if (this.acceptKw("order")) {
      this.expectKw("by");
      do {
        const expr = this.parseExpr();
        let dir: "asc" | "desc" = "asc";
        if (this.acceptKw("asc")) dir = "asc";
        else if (this.acceptKw("desc")) dir = "desc";
        stmt.orderBy.push({ expr, dir, ...this.parseNulls(dir) });
      } while (this.acceptOp(","));
    }
    if (this.acceptKw("limit")) {
      const t = this.next();
      if (t.type === "param") stmt.limitParam = t.paramIndex!;
      else if (t.type === "number") stmt.limit = Number(t.value);
      else throw this.err("LIMIT expects a number");
    }
    if (this.acceptKw("offset")) {
      const t = this.next();
      if (t.type === "param") stmt.offsetParam = t.paramIndex!;
      else if (t.type === "number") stmt.offset = Number(t.value);
      else throw this.err("OFFSET expects a number");
    }
    return stmt;
  }

  /** A select core: WITH … SELECT … FROM/JOIN/WHERE/GROUP/HAVING — no set-op, ORDER BY, or LIMIT. */
  /** The clause list of a leading `WITH a AS (…), b AS (…)`. */
  parseWithClauses(): NonNullable<SelectStmt["with"]> {
    this.expectKw("with");
    const withClauses: NonNullable<SelectStmt["with"]> = [];
    do {
      const name = this.ident();
      this.expectKw("as");
      this.expectOp("(");
      const sub = this.parseSelect();
      this.expectOp(")");
      withClauses.push({ name, select: sub });
    } while (this.acceptOp(","));
    return withClauses;
  }

  private parseSelectCore(): SelectStmt {
    let withClauses: SelectStmt["with"];
    if (this.isKw("with")) withClauses = this.parseWithClauses();

    this.expectKw("select");
    const distinct = this.acceptKw("distinct");
    let distinctOn: Expr[] | undefined;
    if (distinct && this.acceptKw("on")) {
      this.expectOp("(");
      distinctOn = [];
      do {
        distinctOn.push(this.parseExpr());
      } while (this.acceptOp(","));
      this.expectOp(")");
    }

    const items: SelectItem[] = [];
    do {
      items.push(this.parseSelectItem());
    } while (this.acceptOp(","));

    const stmt: SelectStmt = {
      k: "select",
      with: withClauses,
      distinct,
      distinctOn,
      items,
      joins: [],
      groupBy: [],
      orderBy: [],
    };

    if (this.acceptKw("from")) {
      stmt.from = this.parseFromItem();
      for (;;) {
        if (this.acceptOp(",")) {
          stmt.joins.push({ type: "cross", item: this.parseFromItem() });
          continue;
        }
        const j = this.tryParseJoin();
        if (!j) break;
        stmt.joins.push(j);
      }
    }

    if (this.acceptKw("where")) stmt.where = this.parseExpr();
    if (this.acceptKw("group")) {
      this.expectKw("by");
      do {
        stmt.groupBy.push(this.parseExpr());
      } while (this.acceptOp(","));
    }
    if (this.acceptKw("having")) stmt.having = this.parseExpr();
    return stmt;
  }

  private parseSelectItem(): SelectItem {
    if (this.isOp("*")) {
      this.pos++;
      return { star: true };
    }
    // qualifier.*
    if (this.peek().type === "ident" && this.isOp(".", 1) && this.isOp("*", 2)) {
      const q = this.ident();
      this.expectOp(".");
      this.expectOp("*");
      return { starQualifier: q };
    }
    const expr = this.parseExpr();
    let alias: string | undefined;
    if (this.acceptKw("as")) {
      alias = this.ident();
    } else if (this.peek().type === "ident" && !this.isReservedFollow()) {
      // implicit alias: `expr alias`
      alias = this.ident();
    }
    return { expr, alias };
  }

  /** Keywords that may follow a select expression and must NOT be eaten as an alias. */
  private isReservedFollow(): boolean {
    return (
      this.isKw("from") ||
      this.isKw("where") ||
      this.isKw("group") ||
      this.isKw("order") ||
      this.isKw("having") ||
      this.isKw("limit") ||
      this.isKw("offset") ||
      this.isKw("join") ||
      this.isKw("inner") ||
      this.isKw("left") ||
      this.isKw("right") ||
      this.isKw("full") ||
      this.isKw("outer") ||
      this.isKw("cross") ||
      this.isKw("on") ||
      this.isKw("as") ||
      this.isKw("union") ||
      this.isKw("except") ||
      this.isKw("intersect") ||
      // A write's RETURNING clause follows its source SELECT / FROM item —
      // eating it as an implicit alias derails `INSERT … SELECT … RETURNING *`.
      this.isKw("returning")
    );
  }

  private parseFromItem(): FromItem {
    if (this.isOp("(")) {
      this.expectOp("(");
      const select = this.parseSelect();
      this.expectOp(")");
      const alias = this.parseAlias() ?? "_sub";
      return { kind: "subquery", select, alias };
    }
    // dotted name (schema.table) — only information_schema.columns is special
    let name = this.ident();
    if (this.isOp(".")) {
      this.expectOp(".");
      name = `${name}.${this.ident()}`;
    }
    const alias = this.parseAlias();
    const lower = name.toLowerCase();
    if (lower === "information_schema.columns") {
      return { kind: "infoschema", which: "columns", alias: alias ?? name };
    }
    if (lower === "information_schema.tables") {
      return { kind: "infoschema", which: "tables", alias: alias ?? name };
    }
    // Postgres default search_path resolves an explicit `public.` to the bare table.
    if (lower.startsWith("public.")) {
      const bare = name.slice(name.indexOf(".") + 1);
      return { kind: "table", name: bare, alias: alias ?? bare };
    }
    return { kind: "table", name, alias: alias ?? name };
  }

  private parseAlias(): string | undefined {
    if (this.acceptKw("as")) return this.ident();
    if (this.peek().type === "ident" && !this.isReservedFollow()) return this.ident();
    return undefined;
  }

  private tryParseJoin(): JoinClause | null {
    let type: JoinClause["type"] = "inner";
    const start = this.pos;
    if (this.acceptKw("inner")) {
      type = "inner";
    } else if (this.acceptKw("left")) {
      this.acceptKw("outer");
      type = "left";
    } else if (this.acceptKw("right")) {
      this.acceptKw("outer");
      type = "right";
    } else if (this.acceptKw("full")) {
      this.acceptKw("outer");
      type = "full";
    } else if (this.acceptKw("cross")) {
      type = "cross";
    }
    if (!this.acceptKw("join")) {
      this.pos = start;
      return null;
    }
    const item = this.parseFromItem();
    let on: Expr | undefined;
    if (this.acceptKw("on")) on = this.parseExpr();
    return { type, item, on };
  }

  // ── expressions (precedence climbing) ──────────────────────────────────────
  parseExpr(): Expr {
    return this.parseOr();
  }
  private parseOr(): Expr {
    let l = this.parseAnd();
    while (this.isKw("or")) {
      this.pos++;
      l = { k: "binary", op: "or", l, r: this.parseAnd() };
    }
    return l;
  }
  private parseAnd(): Expr {
    let l = this.parseNot();
    while (this.isKw("and")) {
      this.pos++;
      l = { k: "binary", op: "and", l, r: this.parseNot() };
    }
    return l;
  }
  private parseNot(): Expr {
    if (this.acceptKw("not")) return { k: "not", e: this.parseNot() };
    return this.parseComparison();
  }
  private parseComparison(): Expr {
    let l = this.parseAdditive();
    for (;;) {
      if (this.isOp("=") || this.isOp("<>") || this.isOp("!=") || this.isOp("<") || this.isOp("<=") || this.isOp(">") || this.isOp(">=")) {
        const op = this.next().value;
        l = { k: "binary", op: op === "!=" ? "<>" : op, l, r: this.parseAdditive() };
        continue;
      }
      if (this.isKw("like") || this.isKw("ilike")) {
        const op = this.next().value.toLowerCase();
        l = { k: "binary", op, l, r: this.parseAdditive() };
        continue;
      }
      // POSIX regex match: ~ ~* !~ !~*
      if (this.isOp("~") || this.isOp("~*") || this.isOp("!~") || this.isOp("!~*")) {
        const op = this.next().value;
        l = { k: "binary", op, l, r: this.parseAdditive() };
        continue;
      }
      if (this.isKw("is")) {
        this.pos++;
        const negated = this.acceptKw("not");
        // IS [NOT] DISTINCT FROM — null-safe (in)equality.
        if (this.acceptKw("distinct")) {
          this.expectKw("from");
          l = { k: "binary", op: negated ? "isnotdistinct" : "isdistinct", l, r: this.parseAdditive() };
          continue;
        }
        this.expectKw("null");
        l = { k: "is", e: l, negated };
        continue;
      }
      if (this.isKw("in") || (this.isKw("not") && this.isKw("in", 1))) {
        const negated = this.acceptKw("not");
        this.expectKw("in");
        this.expectOp("(");
        if (this.isKw("select") || this.isKw("with")) {
          const sub = this.parseSelect();
          this.expectOp(")");
          l = { k: "in", e: l, sub, negated };
          continue;
        }
        const list: Expr[] = [];
        if (!this.isOp(")")) {
          do {
            list.push(this.parseExpr());
          } while (this.acceptOp(","));
        }
        this.expectOp(")");
        l = { k: "in", e: l, list, negated };
        continue;
      }
      if (this.isKw("between") || (this.isKw("not") && this.isKw("between", 1))) {
        const negated = this.acceptKw("not");
        this.expectKw("between");
        const lo = this.parseAdditive();
        this.expectKw("and");
        const hi = this.parseAdditive();
        l = { k: "between", e: l, lo, hi, negated };
        continue;
      }
      break;
    }
    return l;
  }
  private parseAdditive(): Expr {
    let l = this.parseMultiplicative();
    for (;;) {
      if (this.isOp("+") || this.isOp("-") || this.isOp("||")) {
        const op = this.next().value;
        l = { k: "binary", op, l, r: this.parseMultiplicative() };
        continue;
      }
      break;
    }
    return l;
  }
  private parseMultiplicative(): Expr {
    let l = this.parseUnary();
    for (;;) {
      if (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
        const op = this.next().value;
        l = { k: "binary", op, l, r: this.parseUnary() };
        continue;
      }
      break;
    }
    return l;
  }
  private parseUnary(): Expr {
    if (this.isOp("-")) {
      this.pos++;
      return { k: "unary", op: "-", e: this.parseUnary() };
    }
    if (this.isOp("+")) {
      this.pos++;
      return this.parseUnary();
    }
    return this.parsePostfix();
  }
  private parsePostfix(): Expr {
    let e = this.parsePrimary();
    for (;;) {
      if (this.isOp("->") || this.isOp("->>")) {
        const op = this.next().value as "->" | "->>";
        e = { k: "json", op, l: e, r: this.parsePrimary() };
        continue;
      }
      if (this.isOp("::")) {
        this.pos++;
        // type may be multiple words (double precision)
        const words: string[] = [this.ident()];
        while (this.peek().type === "ident" && !this.isReservedFollow() && !this.isOp(",") && !this.isOp(")")) {
          // only continue for known 2-word types
          if (words.join(" ").toLowerCase() === "double") words.push(this.next().value);
          else break;
        }
        if (this.isOp("(")) this.skipParens(); // e.g. ::numeric(10,2)
        e = { k: "cast", e, type: words.join(" ").toLowerCase() };
        continue;
      }
      break;
    }
    return e;
  }
  private parsePrimary(): Expr {
    const t = this.peek();
    if (this.isOp("(")) {
      this.pos++;
      if (this.isKw("select") || this.isKw("with")) {
        const select = this.parseSelect();
        this.expectOp(")");
        return { k: "subquery", select };
      }
      const e = this.parseExpr();
      this.expectOp(")");
      return e;
    }
    if (t.type === "number") {
      this.pos++;
      return { k: "num", v: Number(t.value) };
    }
    if (t.type === "string") {
      this.pos++;
      return { k: "str", v: t.value };
    }
    if (t.type === "param") {
      this.pos++;
      return { k: "param", i: t.paramIndex! };
    }
    if (this.isOp("*")) {
      this.pos++;
      return { k: "star" };
    }
    if (t.type === "ident") {
      const lower = t.value.toLowerCase();
      if (!t.quoted && lower === "true") {
        this.pos++;
        return { k: "bool", v: true };
      }
      if (!t.quoted && lower === "false") {
        this.pos++;
        return { k: "bool", v: false };
      }
      if (!t.quoted && lower === "null") {
        this.pos++;
        return { k: "null" };
      }
      // INTERVAL 'N unit' literal.
      if (!t.quoted && lower === "interval" && this.peek(1).type === "string") {
        this.pos++; // interval
        const body = this.next().value;
        const { months, ms } = parseIntervalLiteral(body);
        return { k: "interval", months, ms, text: body };
      }
      // Paren-less temporal pseudo-functions (Postgres allows no parens).
      if (
        !t.quoted &&
        (lower === "current_date" || lower === "current_timestamp" || lower === "current_time") &&
        !this.isOp("(", 1)
      ) {
        this.pos++;
        return { k: "func", name: lower, args: [] };
      }
      // EXISTS (subquery)
      if (!t.quoted && lower === "exists" && this.isOp("(", 1)) {
        this.pos++; // exists
        this.expectOp("(");
        const select = this.parseSelect();
        this.expectOp(")");
        return { k: "exists", select };
      }
      // CASE … WHEN … END
      if (!t.quoted && lower === "case") {
        return this.parseCase();
      }
      // CAST(expr AS type) — alternate cast syntax (the `::type` form is in parsePostfix).
      if (!t.quoted && lower === "cast" && this.isOp("(", 1)) {
        this.pos++; // cast
        this.expectOp("(");
        const e = this.parseExpr();
        this.expectKw("as");
        const type = this.parseTypeName();
        this.expectOp(")");
        return { k: "cast", e, type };
      }
      // EXTRACT(field FROM expr) — desugar to date_part('field', expr).
      if (!t.quoted && lower === "extract" && this.isOp("(", 1)) {
        this.pos++; // extract
        this.expectOp("(");
        const field = this.ident().toLowerCase();
        this.expectKw("from");
        const src = this.parseExpr();
        this.expectOp(")");
        return { k: "func", name: "date_part", args: [{ k: "str", v: field }, src] };
      }
      // SUBSTRING(str FROM start [FOR len]) — SQL-standard form (comma form falls through).
      if (!t.quoted && lower === "substring" && this.isOp("(", 1)) {
        this.pos++;
        this.expectOp("(");
        const args: Expr[] = [this.parseExpr()];
        if (this.acceptKw("from")) {
          args.push(this.parseExpr());
          if (this.acceptKw("for")) args.push(this.parseExpr());
        } else {
          while (this.acceptOp(",")) args.push(this.parseExpr());
        }
        this.expectOp(")");
        return { k: "func", name: "substr", args };
      }
      // POSITION(sub IN str) — the substring index. `sub` is parsed below IN.
      if (!t.quoted && lower === "position" && this.isOp("(", 1)) {
        this.pos++;
        this.expectOp("(");
        const sub = this.parseAdditive();
        this.expectKw("in");
        const str = this.parseExpr();
        this.expectOp(")");
        return { k: "func", name: "position", args: [sub, str] };
      }
      // function call?
      if (this.isOp("(", 1)) {
        const name = this.next().value.toLowerCase();
        this.expectOp("(");
        let star = false;
        let distinct = false;
        const args: Expr[] = [];
        if (this.isOp("*")) {
          this.pos++;
          star = true;
        } else if (!this.isOp(")")) {
          distinct = this.acceptKw("distinct");
          do {
            args.push(this.parseExpr());
          } while (this.acceptOp(","));
        }
        this.expectOp(")");
        // aggregate FILTER (WHERE …)
        let filter: Expr | undefined;
        if (this.isKw("filter")) {
          this.pos++;
          this.expectOp("(");
          this.expectKw("where");
          filter = this.parseExpr();
          this.expectOp(")");
        }
        // window: OVER (PARTITION BY … ORDER BY …)
        let over: WindowSpec | undefined;
        if (this.isKw("over")) {
          this.pos++;
          this.expectOp("(");
          const partitionBy: Expr[] = [];
          if (this.acceptKw("partition")) {
            this.expectKw("by");
            do {
              partitionBy.push(this.parseExpr());
            } while (this.acceptOp(","));
          }
          const orderBy: OrderKey[] = [];
          if (this.acceptKw("order")) {
            this.expectKw("by");
            do {
              const expr = this.parseExpr();
              let dir: "asc" | "desc" = "asc";
              if (this.acceptKw("asc")) dir = "asc";
              else if (this.acceptKw("desc")) dir = "desc";
              orderBy.push({ expr, dir, ...this.parseNulls(dir) });
            } while (this.acceptOp(","));
          }
          this.expectOp(")");
          over = { partitionBy, orderBy };
        }
        return { k: "func", name, args, star, filter, over, distinct };
      }
      // column reference, possibly qualified table.col
      this.pos++;
      if (this.isOp(".")) {
        this.expectOp(".");
        const col = this.ident();
        return { k: "col", table: t.value, name: col };
      }
      return { k: "col", name: t.value };
    }
    throw this.err("unexpected token in expression");
  }

  private parseCase(): Expr {
    this.expectKw("case");
    // Simple form `CASE <operand> WHEN <value> …` vs searched `CASE WHEN <cond> …`.
    let operand: Expr | undefined;
    if (!this.isKw("when")) operand = this.parseExpr();
    const whens: Array<{ when: Expr; then: Expr }> = [];
    while (this.acceptKw("when")) {
      const when = this.parseExpr();
      this.expectKw("then");
      const then = this.parseExpr();
      whens.push({ when, then });
    }
    let els: Expr | undefined;
    if (this.acceptKw("else")) els = this.parseExpr();
    this.expectKw("end");
    return { k: "case", operand, whens, els };
  }

  /** Parse a type name after AS / `::` — handles `double precision` and `numeric(p,s)`. */
  private parseTypeName(): string {
    const words: string[] = [this.ident()];
    if (
      words[0].toLowerCase() === "double" &&
      this.peek().type === "ident" &&
      this.peek().value.toLowerCase() === "precision"
    ) {
      words.push(this.next().value);
    }
    if (this.isOp("(")) this.skipParens(); // e.g. numeric(10,2)
    return words.join(" ").toLowerCase();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Executor
// ─────────────────────────────────────────────────────────────────────────────

/** A row during FROM/JOIN evaluation: alias → { column → value }. */
type JoinedRow = Map<string, Record<string, unknown>>;

interface RowSet {
  columns: string[];
  rows: Record<string, unknown>[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Infer the Postgres-dialect type string for a derived column from its values. */
function inferPgType(values: unknown[]): string {
  let sawNum = false;
  let sawFloat = false;
  let sawBool = false;
  let sawStr = false;
  let sawJson = false;
  let sawAny = false;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    sawAny = true;
    if (typeof v === "boolean") sawBool = true;
    else if (typeof v === "number") {
      sawNum = true;
      if (!Number.isInteger(v)) sawFloat = true;
    } else if (typeof v === "string") sawStr = true;
    else sawJson = true;
  }
  if (!sawAny) return "text";
  if (sawJson) return "jsonb";
  if (sawBool && !sawNum && !sawStr) return "boolean";
  if (sawNum && !sawBool && !sawStr) return sawFloat ? "double precision" : "bigint";
  if (sawStr && !sawNum && !sawBool) return "text";
  return "jsonb";
}

/** A virtual/foreign table contributed to `information_schema` by a higher layer. */
export interface CatalogColumn {
  name: string;
  type: string;
  /** false ⇒ a required key / NOT NULL — surfaced as `is_nullable = 'NO'`. */
  nullable?: boolean;
  /** Free-text column description; valid enum values live here, so a droid can
   *  discover them via `SELECT column_name, description FROM information_schema.columns`. */
  description?: string;
}

export interface CatalogTable {
  name: string;
  columns: CatalogColumn[];
}

export interface MemoryBackendOptions {
  /** Restore from bytes produced by a previous {@link MemoryBackend.dump}. */
  load?: Uint8Array;
  /**
   * Supply extra tables to `information_schema.tables` / `.columns` without
   * materializing them — the seam the glove-scratchpad database emulator uses to
   * advertise resource (foreign) tables for catalog discovery. The engine stays
   * tool-agnostic: it just asks for additional catalog rows. Called on every
   * `information_schema` query, so a changing catalog (e.g. MCP servers
   * connecting) is reflected live.
   */
  catalogProvider?: () => CatalogTable[];
  /**
   * Start with these tables, without writing `CREATE TABLE` and `INSERT`. Give
   * each row a value for every column, `null` where there is none. The rows
   * are used as they are and not copied.
   */
  tables?: ReadonlyArray<MemoryTable>;
  /**
   * What `now()` and `current_date` answer, asked once per call so that one
   * query sees one time. Without it they come from a clock that starts when
   * the backend is created and only moves when it is read.
   */
  now?: () => Date;
  /**
   * Answer as Postgres does in the places where this engine by default answers
   * something else. Off by default, so that a query keeps the answer it had.
   *
   * Text is read by what it holds, where Postgres would go by the type of its column:
   *
   * - Next to a number, text that is a number counts as one, so `total > '5'`
   *   is right. Comparing a number with any other text is an error, and so is
   *   such text in `sum`, `abs` or a cast to a number.
   * - Moments (`2026-12-26T09:12:00Z`) compare by time and not letter by
   *   letter, so `at >= '2026-12-26T12:00:00+03:00'` is right for values kept in
   *   UTC. A day (`2026-12-26`) counts as its midnight, and a moment without a
   *   zone is in UTC.
   * - `at::date` gives the day, `x::timestamptz` the moment in UTC, `due + 7`
   *   moves a day, `current_date - due` counts days, and a month after
   *   31 January is the last day of February.
   *
   * And:
   *
   * - A grouped query has every operator that a plain one has, and `NOT`, `AND`
   *   and `OR` over NULL are NULL there too.
   * - A condition has to be true, false or NULL. A piece of text or a number in
   *   its place, as in `WHERE data->>'open'`, is an error.
   * - An `ORDER BY` that can't be worked out is an error, and not left out.
   * - Rows that a condition `a.x = b.y` rules out aren't compared one by one, and
   *   a subquery that doesn't depend on the row around it runs once.
   * - A `RIGHT` or `FULL JOIN` gives NULLs for a left side without rows.
   * - A number cast to an integer is rounded and not cut off.
   * - JSON in `||`, `concat` and the like is written as JSON.
   * - A string, quoted name or comment that never ends is an error.
   */
  strict?: boolean;
  /**
   * Stop a query that reads more rows than this, counting each pair a join
   * compares. Without it, a query that joins big tables without a condition
   * can hold the process for hours.
   */
  maxRowsRead?: number;
}

/** A table to start with, and its rows. See {@link MemoryBackendOptions.tables}. */
export interface MemoryTable extends CatalogTable {
  rows: Record<string, unknown>[];
}

/** The rows of one FROM item, under the name it has in the query. */
interface Source {
  alias: string;
  columns: string[];
  rows: Record<string, unknown>[];
}

/** Where each value of a column stands in the rows of a table. `type` is the one type its values have, and undefined when they are all NULL. */
interface RowIndex {
  type: string | undefined;
  places: Map<string | number, number[]>;
}

/** Sentinel: a column name is absent in a scope (distinct from a null value). */
const COLUMN_ABSENT = Symbol("column_absent");

export class MemoryBackend implements SqlBackend {
  private tables = new Map<string, CatTable>();
  /** Stack of enclosing rows, so a correlated subquery can resolve outer columns. */
  private subqueryOuter: JoinedRow[] = [];
  /** Active window-function values during a windowed projection (expr → value per row). */
  private currentWindow: { vals: Map<Expr, unknown[]>; index: number } | null = null;
  /** CTEs in scope for the SELECT currently executing, so subqueries can see them. */
  private currentCtes: Map<string, RowSet> = new Map();
  /** Monotonic logical clock backing `now()` so insert order is always stable. */
  private clock: number;
  /** Extra catalog tables advertised in `information_schema` (see options). */
  private catalogProvider?: () => CatalogTable[];
  /** The time this call sees, when the caller gave a clock of its own. */
  private moment?: string;
  /** Rows read so far in this call, against `maxRowsRead`. */
  private rowsRead = 0;
  /** Where each value of a column stands, by the rows it is in. Only kept while a SELECT runs, when no row can change. */
  private indexes?: WeakMap<object, Map<string, RowIndex | null>>;
  /** What the subqueries that don't depend on the row around them gave, by the CTEs they saw. Null for one that does depend on it. */
  private standalone?: WeakMap<object, Map<SelectStmt, RowSet | null>>;

  private constructor(
    seed: number,
    private readonly options: Pick<MemoryBackendOptions, "now" | "strict" | "maxRowsRead">,
  ) {
    this.clock = seed;
  }

  static async create(opts: MemoryBackendOptions = {}): Promise<MemoryBackend> {
    // Seed the clock from wall time for human-readable timestamps; it only ever
    // increases, so ordering is correct regardless of clock resolution.
    const be = new MemoryBackend(Date.now(), { now: opts.now, strict: opts.strict, maxRowsRead: opts.maxRowsRead });
    be.catalogProvider = opts.catalogProvider;
    if (opts.load) be.restore(opts.load);
    for (const { name, columns, rows } of opts.tables ?? []) {
      be.tables.set(name, { name, columns: columns.map((c) => ({ name: c.name, type: c.type })), rows });
    }
    return be;
  }

  // ── SqlBackend ─────────────────────────────────────────────────────────────

  async query(sql: string, params: unknown[] = []): Promise<SqlResult> {
    let result: SqlResult = { rows: [], fields: [] };
    this.begin();
    for (const stmt of this.parseAll(sql)) {
      result = this.run(stmt, params);
    }
    return result;
  }

  async exec(sql: string): Promise<void> {
    this.begin();
    for (const stmt of this.parseAll(sql)) this.run(stmt, []);
  }

  /** Start a call: its time, its count, and nothing left over from one that failed halfway. */
  private begin(): void {
    this.rowsRead = 0;
    this.moment = undefined;
    if (this.options.now) this.moment = this.options.now().toISOString();
    else if (this.options.strict) this.moment = this.now();
    this.currentCtes = new Map();
    this.currentWindow = null;
  }

  async dump(): Promise<Uint8Array> {
    const state: SerializedState = {
      v: 1,
      clock: this.clock,
      tables: [...this.tables.values()].map((t) => ({
        name: t.name,
        columns: t.columns,
        rows: t.rows,
      })),
    };
    return new TextEncoder().encode(JSON.stringify(state));
  }

  async close(): Promise<void> {
    this.tables.clear();
  }

  // ── plumbing ────────────────────────────────────────────────────────────

  private restore(bytes: Uint8Array): void {
    const state = JSON.parse(new TextDecoder().decode(bytes)) as SerializedState;
    this.clock = state.clock ?? this.clock;
    this.tables.clear();
    for (const t of state.tables) {
      this.tables.set(t.name, { name: t.name, columns: t.columns, rows: t.rows });
    }
  }

  private now(): string {
    if (this.moment) return this.moment;
    this.clock += 1;
    return new Date(this.clock).toISOString();
  }

  /** Whether two values are equal. With `strict`, two ways of writing one moment are. */
  private equal(a: unknown, b: unknown): boolean {
    return looseEq(a, b) || (this.options.strict === true && compareMoments(a, b) === 0);
  }

  /** Put two values in order, whatever they are. This is what sorting uses. */
  private compare(a: unknown, b: unknown): number {
    return (this.options.strict ? compareMoments(a, b) ?? compareNumbers(a, b) : undefined) ?? compareValues(a, b);
  }

  /** Compare two values for a query that asks which is greater. With `strict` there is no answer for a number and a word. */
  private compareStrictly(a: unknown, b: unknown): number {
    if (this.options.strict && (typeof a === "number") !== (typeof b === "number") && compareNumbers(a, b) === undefined) {
      throw new Error(`MemoryBackend: cannot compare ${showValue(a)} with ${showValue(b)}`);
    }
    return this.compare(a, b);
  }

  private cast(v: unknown, type: string): unknown {
    if (!this.options.strict || v === null || v === undefined) return castValue(v, type);
    const refuse = (): never => {
      throw new Error(`MemoryBackend: invalid input syntax for type ${type}: ${showValue(v)}`);
    };
    if (type === "boolean" || type === "bool") return toPgBool(v);
    if (type === "date" || type === "timestamp" || type === "timestamptz") {
      const text = writeMoment((readMoment(v) ?? refuse()).ms);
      return type === "date" ? text.slice(0, 10) : text;
    }
    const result = castValue(v, type);
    if (typeof result !== "number") return result;
    if (!Number.isFinite(result)) return refuse();
    if (!type.endsWith("int") && type !== "integer") return result;
    if (typeof v === "string" && Number(v) !== result) return refuse();
    // Postgres rounds a half away from zero, and Math.round takes -2.5 to -2.
    return Math.sign(num(v)) * Math.round(Math.abs(num(v)));
  }

  /** With `strict`, refuse a result that isn't a number because of what it was worked out from. */
  private checkNumber(result: unknown, what: string, from: unknown[]): unknown {
    if (this.options.strict && typeof result === "number" && !Number.isFinite(result)) {
      throw new Error(`MemoryBackend: ${what} can't work with ${from.map(showValue).join(", ")}`);
    }
    return result;
  }

  /** The time that a date function was given. */
  private readTime(v: unknown): Date {
    const d = this.options.strict ? new Date(readMoment(v)?.ms ?? NaN) : new Date(String(v));
    if (Number.isNaN(d.getTime())) throw new Error(`MemoryBackend: invalid input syntax for type timestamp: "${v}"`);
    return d;
  }

  private addInterval(v: unknown, interval: IntervalVal, sign: 1 | -1): string {
    const from = this.options.strict ? readMoment(v) : undefined;
    return from ? moveMoment(from, interval, sign) : addInterval(v, interval, sign < 0);
  }

  private countRead(rows: number): void {
    const { maxRowsRead } = this.options;
    this.rowsRead += rows;
    if (maxRowsRead !== undefined && this.rowsRead > maxRowsRead) {
      throw new Error(`MemoryBackend: this query was stopped after comparing ${maxRowsRead} rows. Give every JOIN a condition, or join fewer tables`);
    }
  }

  private parseAll(sql: string): Stmt[] {
    return parseStatements(sql, { strict: this.options.strict });
  }

  private getTable(name: string): CatTable {
    let t = this.tables.get(name);
    if (!t) {
      // Case-insensitive fallback — Postgres folds an unquoted `FROM Emails` to
      // `emails`. Physical names are lowercase, so this only ever resolves a
      // mismatch, never masks a real one.
      const target = name.toLowerCase();
      for (const [k, v] of this.tables) {
        if (k.toLowerCase() === target) {
          t = v;
          break;
        }
      }
    }
    if (!t) throw new Error(`MemoryBackend: relation "${name}" does not exist`);
    return t;
  }

  // ── statement dispatch ────────────────────────────────────────────────────

  private run(stmt: Stmt, params: unknown[]): SqlResult {
    switch (stmt.k) {
      case "select": {
        // Only with `strict`, because a pair of rows that isn't compared can't fail either, and by default a query fails where it always did.
        if (this.options.strict) {
          this.indexes = new WeakMap();
          this.standalone = new WeakMap();
        }
        try {
          const rs = this.execSelect(stmt, params, new Map());
          return { rows: rs.rows, fields: rs.columns.map((name) => ({ name })) };
        } finally {
          this.indexes = this.standalone = undefined;
        }
      }
      case "createTable":
        this.execCreateTable(stmt, params);
        return { rows: [], fields: [] };
      case "dropTable":
        if (!this.tables.has(stmt.name)) {
          if (stmt.ifExists) return { rows: [], fields: [] };
          throw new Error(`MemoryBackend: relation "${stmt.name}" does not exist`);
        }
        this.tables.delete(stmt.name);
        return { rows: [], fields: [] };
      case "insert": {
        const rows = this.execInsert(stmt, params);
        return stmt.returning ? this.projectReturning(stmt.table, rows, stmt.returning, params) : { rows: [], fields: [] };
      }
      case "delete":
      case "update": {
        // Leading CTEs are visible to SET/WHERE subqueries via currentCtes.
        const prev = this.currentCtes;
        if (stmt.with) {
          const merged = new Map(prev);
          for (const cte of stmt.with) merged.set(cte.name, this.execSelect(cte.select, params, merged));
          this.currentCtes = merged;
        }
        try {
          const rows = stmt.k === "delete" ? this.execDelete(stmt, params) : this.execUpdate(stmt, params);
          return stmt.returning ? this.projectReturning(stmt.table, rows, stmt.returning, params) : { rows: [], fields: [] };
        } finally {
          this.currentCtes = prev;
        }
      }
      // Transaction control is a no-op on the auto-commit MemoryBackend; a higher
      // layer interprets BEGIN/COMMIT/ROLLBACK to stage and gate side effects.
      case "begin":
      case "commit":
      case "rollback":
        return { rows: [], fields: [] };
      case "explain":
        // No cost-based planner; report the statement is parseable/executable
        // WITHOUT running it (so EXPLAIN never triggers side effects).
        return {
          rows: [{ "QUERY PLAN": `MemoryBackend: ${stmt.statement.k} (no cost-based planner)` }],
          fields: [{ name: "QUERY PLAN" }],
        };
    }
  }

  private execCreateTable(stmt: CreateTableStmt, params: unknown[]): void {
    if (this.tables.has(stmt.name)) {
      if (stmt.ifNotExists) return;
      throw new Error(`MemoryBackend: relation "${stmt.name}" already exists`);
    }
    if (stmt.asSelect) {
      const rs = this.execSelect(stmt.asSelect, params, new Map());
      const columns: CatColumn[] = rs.columns.map((name) => ({
        name,
        type: inferPgType(rs.rows.map((r) => r[name])),
      }));
      this.tables.set(stmt.name, { name: stmt.name, columns, rows: rs.rows });
      return;
    }
    this.tables.set(stmt.name, { name: stmt.name, columns: stmt.columns, rows: [] });
  }

  private execInsert(stmt: InsertStmt, params: unknown[]): Record<string, unknown>[] {
    const inserted: Record<string, unknown>[] = [];
    const table = this.getTable(stmt.table);
    const colNames = stmt.columns ?? table.columns.map((c) => c.name);
    if (stmt.columns) {
      // Reject names the table never declared — otherwise the stored row carries
      // columns absent from `table.columns`/`information_schema`, and `SELECT *`
      // and explicit predicates would observe different schemas.
      const declared = new Set(table.columns.map((c) => c.name));
      for (const name of colNames) {
        if (!declared.has(name)) {
          throw new Error(
            `MemoryBackend: column "${name}" of relation "${stmt.table}" does not exist`,
          );
        }
      }
    }
    // INSERT … SELECT: run the source query and map its output columns positionally
    // onto the target columns.
    if (stmt.asSelect) {
      const rs = this.execSelect(stmt.asSelect, params, new Map());
      for (const src of rs.rows) {
        if (rs.columns.length !== colNames.length) {
          throw new Error(`MemoryBackend: INSERT column/value count mismatch on "${stmt.table}"`);
        }
        const row: Record<string, unknown> = {};
        const provided = new Set<string>();
        for (let i = 0; i < colNames.length; i++) {
          row[colNames[i]] = src[rs.columns[i]] ?? null;
          provided.add(colNames[i]);
        }
        for (const col of table.columns) {
          if (provided.has(col.name)) continue;
          row[col.name] = col.default ? this.evalExpr(col.default, new Map(), params) : null;
        }
        this.applyInsertRow(table, row, stmt, params, inserted);
      }
      return inserted;
    }
    for (const valueExprs of stmt.rows) {
      if (valueExprs.length !== colNames.length) {
        throw new Error(`MemoryBackend: INSERT column/value count mismatch on "${stmt.table}"`);
      }
      const row: Record<string, unknown> = {};
      const provided = new Set<string>();
      for (let i = 0; i < colNames.length; i++) {
        row[colNames[i]] = this.evalExpr(valueExprs[i], new Map(), params);
        provided.add(colNames[i]);
      }
      for (const col of table.columns) {
        if (provided.has(col.name)) continue;
        row[col.name] = col.default ? this.evalExpr(col.default, new Map(), params) : null;
      }
      this.applyInsertRow(table, row, stmt, params, inserted);
    }
    return inserted;
  }

  /** Insert one row, honoring ON CONFLICT (target-column upsert). `excluded.<col>`
   *  in a DO UPDATE refers to the row that would have been inserted. */
  private applyInsertRow(
    table: CatTable,
    row: Record<string, unknown>,
    stmt: InsertStmt,
    params: unknown[],
    inserted: Record<string, unknown>[],
  ): void {
    const oc = stmt.onConflict;
    if (oc?.target?.length) {
      const hit = table.rows.find((er) => oc.target!.every((c) => this.equal(er[c], row[c])));
      if (hit) {
        if (oc.action === "nothing") return;
        const jr: JoinedRow = new Map([
          [stmt.table, hit],
          ["excluded", row],
        ]);
        for (const { col, value } of oc.set ?? []) hit[col] = this.evalExpr(value, jr, params);
        inserted.push(hit);
        return;
      }
    }
    table.rows.push(row);
    inserted.push(row);
  }

  private execDelete(stmt: DeleteStmt, params: unknown[]): Record<string, unknown>[] {
    const table = this.getTable(stmt.table);
    if (!stmt.where) {
      const all = table.rows;
      table.rows = [];
      return all;
    }
    const removed: Record<string, unknown>[] = [];
    table.rows = table.rows.filter((r) => {
      const jr: JoinedRow = new Map([[stmt.table, r]]);
      const del = this.holds(this.evalExpr(stmt.where!, jr, params));
      if (del) removed.push(r);
      return !del;
    });
    return removed;
  }

  private execUpdate(stmt: UpdateStmt, params: unknown[]): Record<string, unknown>[] {
    const table = this.getTable(stmt.table);
    const declared = new Set(table.columns.map((c) => c.name));
    for (const { col } of stmt.set) {
      if (!declared.has(col)) {
        throw new Error(`MemoryBackend: column "${col}" of relation "${stmt.table}" does not exist`);
      }
    }
    const updated: Record<string, unknown>[] = [];
    for (const row of table.rows) {
      const jr: JoinedRow = new Map([[stmt.table, row]]);
      if (stmt.where && !this.holds(this.evalExpr(stmt.where, jr, params))) continue;
      for (const { col, value } of stmt.set) {
        row[col] = this.evalExpr(value, jr, params);
      }
      updated.push(row);
    }
    return updated;
  }

  /** Project a write's affected rows through a RETURNING list into a result. */
  private projectReturning(
    table: string,
    rows: Record<string, unknown>[],
    items: SelectItem[],
    params: unknown[],
  ): SqlResult {
    const cols = this.getTable(table).columns.map((c) => c.name);
    const aliasCols = new Map([[table, cols]]);
    const out = rows.map((r) => this.projectRow(items, new Map([[table, r]]), params, aliasCols));
    const names = out.length > 0 ? Object.keys(out[0]) : this.returningNames(items, cols);
    return { rows: out, fields: names.map((name) => ({ name })) };
  }

  private returningNames(items: SelectItem[], cols: string[]): string[] {
    const names: string[] = [];
    for (const it of items) {
      if (it.star || it.starQualifier) names.push(...cols);
      else if (it.expr) names.push(it.alias ?? inferColName(it.expr));
    }
    return dedupeNames(names);
  }

  // ── SELECT ────────────────────────────────────────────────────────────────

  private execSelect(stmt: SelectStmt, params: unknown[], ctes: Map<string, RowSet>): RowSet {
    // Resolve CTEs first (each can see earlier ones) — BEFORE the set-op split so
    // `WITH … SELECT … UNION …` makes the CTEs visible to every branch.
    if (stmt.with) {
      const merged = new Map(ctes);
      for (const cte of stmt.with) {
        merged.set(cte.name, this.execSelect(cte.select, params, merged));
      }
      ctes = merged;
    }
    if (stmt.setOps?.length) return this.execSetOps(stmt, params, ctes);
    // Make these CTEs visible to subqueries evaluated during this SELECT.
    const _prevCtes = this.currentCtes;
    this.currentCtes = ctes;

    // FROM + JOINs → joined rows with an alias→columns map.
    const aliasCols = new Map<string, string[]>();
    let joined: JoinedRow[];
    if (!stmt.from) {
      joined = [new Map()];
    } else {
      const base = this.resolveFrom(stmt.from, params, ctes);
      const rows = this.correlatedRows(stmt, base) ?? base.rows;
      this.countRead(rows.length);
      aliasCols.set(base.alias, base.columns);
      joined = rows.map((r) => new Map([[base.alias, r]]));
      for (const join of stmt.joins) {
        const right = this.resolveFrom(join.item, params, ctes);
        joined = this.applyJoin(joined, right, join, params, aliasCols);
        aliasCols.set(right.alias, right.columns);
      }
    }

    // WHERE
    if (stmt.where) {
      joined = joined.filter((jr) => this.holds(this.evalExpr(stmt.where!, jr, params)));
    }

    const hasAgg = stmt.items.some((it) => it.expr && containsAggregate(it.expr)) || stmt.groupBy.length > 0;

    let out: Record<string, unknown>[];
    let columns: string[];
    let outGroups: JoinedRow[][] = [];

    if (hasAgg) {
      if (this.collectWindowFuncs(stmt.items).length > 0) {
        throw new Error(WINDOW_OVER_GROUPS);
      }
      ({ out, columns, outGroups } = this.projectAggregate(stmt, joined, params, aliasCols));
    } else {
      columns = this.outputColumns(stmt, aliasCols);
      const winFns = this.collectWindowFuncs(stmt.items);
      if (winFns.length > 0) {
        const winVals = this.computeWindows(winFns, joined, params);
        const prev = this.currentWindow;
        out = joined.map((jr, i) => {
          this.currentWindow = { vals: winVals, index: i };
          return this.projectRow(stmt.items, jr, params, aliasCols);
        });
        this.currentWindow = prev;
      } else {
        out = joined.map((jr) => this.projectRow(stmt.items, jr, params, aliasCols));
      }
    }

    // ORDER BY (evaluate against the joined row, then fall back to output alias)
    if (stmt.orderBy.length > 0) {
      // ORDER BY <ordinal> → the output column at that position.
      const keys = stmt.orderBy.map((k) =>
        k.expr.k === "num" && Number.isInteger(k.expr.v) && k.expr.v >= 1 && k.expr.v <= columns.length
          ? { ...k, expr: { k: "col", name: columns[k.expr.v - 1] } as Expr }
          : k,
      );
      if (hasAgg) {
        // Aggregate query: out has one row per GROUP — evaluate ORDER BY over the
        // group (so ORDER BY <grouping col> / <aggregate> is correct), not over a
        // misaligned pre-aggregation joined row.
        const decorated = out.map((row, idx) => ({ row, group: outGroups[idx], idx }));
        decorated.sort((a, b) => {
          for (const key of keys) {
            const av = this.orderValueAgg(key.expr, a, params);
            const bv = this.orderValueAgg(key.expr, b, params);
            const cmp = this.compare(av, bv);
            if (cmp !== 0) return key.dir === "desc" ? -cmp : cmp;
          }
          return a.idx - b.idx;
        });
        out = decorated.map((d) => d.row);
      } else {
        const decorated = out.map((row, idx) => ({ row, jr: joined[idx], idx }));
        decorated.sort((a, b) => {
          for (const key of keys) {
            const av = this.orderValue(key.expr, a, params);
            const bv = this.orderValue(key.expr, b, params);
            const cmp = this.compare(av, bv);
            if (cmp !== 0) return key.dir === "desc" ? -cmp : cmp;
          }
          return a.idx - b.idx; // stable
        });
        out = decorated.map((d) => d.row);
      }
    }

    if (stmt.distinctOn?.length) {
      // Keep the first row per DISTINCT ON key, in the (already-applied) ORDER BY
      // order. Keys are evaluated over the output row, so the key columns must be
      // selected (the common `DISTINCT ON (x) x, …` form).
      const seen = new Set<string>();
      out = out.filter((r) => {
        const jr: JoinedRow = new Map([["", r]]);
        let k: string;
        try {
          k = stableKey(stmt.distinctOn!.map((e) => this.evalExpr(e, jr, params)));
        } catch {
          throw new Error("MemoryBackend: a DISTINCT ON expression must also appear in the SELECT list");
        }
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } else if (stmt.distinct) {
      const seen = new Set<string>();
      out = out.filter((r) => {
        const k = stableKey(columns.map((c) => r[c]));
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }

    out = this.page(stmt, out, params);

    this.currentCtes = _prevCtes;
    return { columns, rows: out };
  }

  /** The rows that OFFSET and LIMIT leave. */
  private page(stmt: SelectStmt, rows: Record<string, unknown>[], params: unknown[]): Record<string, unknown>[] {
    const offset = (stmt.offsetParam === undefined ? stmt.offset : this.countParam("OFFSET", stmt.offsetParam, params)) ?? 0;
    const limit = stmt.limitParam === undefined ? stmt.limit : this.countParam("LIMIT", stmt.limitParam, params);
    const kept = offset > 0 ? rows.slice(offset) : rows;
    return limit === undefined ? kept : kept.slice(0, Math.max(0, limit));
  }

  /** A LIMIT or OFFSET given as a parameter. As in Postgres, NULL is the same as leaving the clause out. */
  private countParam(clause: string, index: number, params: unknown[]): number | undefined {
    const value = bindParam(index, params);
    if (value === null || value === undefined) return undefined;
    const count = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      const given = typeof value === "string" ? `"${value}"` : String(value);
      throw new Error(`MemoryBackend: ${clause} takes a whole number from 0 up, and $${index} is ${given}`);
    }
    return count;
  }

  /** UNION / EXCEPT / INTERSECT: combine branch row-sets, then ORDER/OFFSET/LIMIT the whole. */
  private execSetOps(stmt: SelectStmt, params: unknown[], ctes: Map<string, RowSet>): RowSet {
    const left = this.execBranch(stmt, params, ctes);
    const columns = left.columns;
    let rows = left.rows;
    for (const so of stmt.setOps!) {
      const right = this.execBranch(so.select, params, ctes);
      const aligned = this.alignColumns(columns, right.columns, right.rows);
      rows = this.combineSet(so.op, columns, rows, aligned);
    }
    if (stmt.orderBy.length > 0) {
      const valueOf = (row: Record<string, unknown>, key: OrderKey): unknown =>
        key.expr.k === "num"
          ? row[columns[Number(key.expr.v) - 1]]
          : this.evalExpr(key.expr, new Map([["", row]]), params);
      rows = rows.slice().sort((a, b) => {
        for (const key of stmt.orderBy) {
          const cmp = this.compare(valueOf(a, key), valueOf(b, key));
          if (cmp !== 0) return key.dir === "desc" ? -cmp : cmp;
        }
        return 0;
      });
    }
    return { columns, rows: this.page(stmt, rows, params) };
  }

  /** Run one set-op branch's core (its own set-ops / ORDER BY / LIMIT are deferred to the parent). */
  private execBranch(stmt: SelectStmt, params: unknown[], ctes: Map<string, RowSet>): RowSet {
    return this.execSelect(
      { ...stmt, setOps: undefined, orderBy: [], limit: undefined, offset: undefined, limitParam: undefined, offsetParam: undefined },
      params,
      ctes,
    );
  }

  /** Set operations align by column POSITION — rename the source columns to the target (left) names. */
  private alignColumns(
    target: string[],
    src: string[],
    rows: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    if (src.length === target.length && src.every((c, i) => c === target[i])) return rows;
    return rows.map((r) => {
      const o: Record<string, unknown> = {};
      for (let i = 0; i < target.length; i++) o[target[i]] = r[src[i]];
      return o;
    });
  }

  private combineSet(
    op: SetOp,
    columns: string[],
    left: Record<string, unknown>[],
    right: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    const key = (r: Record<string, unknown>) => stableKey(columns.map((c) => r[c]));
    if (op === "unionAll") return left.concat(right);
    if (op === "union") {
      const seen = new Set<string>();
      const out: Record<string, unknown>[] = [];
      for (const r of left.concat(right)) {
        const k = key(r);
        if (!seen.has(k)) { seen.add(k); out.push(r); }
      }
      return out;
    }
    // INTERSECT / EXCEPT — DISTINCT by default.
    const rset = new Set(right.map(key));
    const want = op === "intersect";
    const seen = new Set<string>();
    const out: Record<string, unknown>[] = [];
    for (const r of left) {
      const k = key(r);
      if (rset.has(k) === want && !seen.has(k)) { seen.add(k); out.push(r); }
    }
    return out;
  }

  private orderValue(
    expr: Expr,
    d: { row: Record<string, unknown>; jr: JoinedRow },
    params: unknown[],
  ): unknown {
    // Allow ORDER BY <output alias> when the expr is a bare name present in output.
    if (expr.k === "col" && !expr.table && expr.name in d.row && !this.aliasHasColumn(d.jr, expr.name)) {
      return d.row[expr.name];
    }
    try {
      return this.evalExpr(expr, d.jr, params);
    } catch (error) {
      if (this.options.strict) throw error;
      return expr.k === "col" ? d.row[expr.name] : null;
    }
  }

  /** ORDER BY value for an aggregate query: output alias first, else evaluate over the group. */
  private orderValueAgg(
    expr: Expr,
    d: { row: Record<string, unknown>; group: JoinedRow[] },
    params: unknown[],
  ): unknown {
    if (expr.k === "col" && !expr.table && expr.name in d.row) return d.row[expr.name];
    try {
      return this.evalAggExpr(expr, d.group ?? [], params);
    } catch (error) {
      if (this.options.strict) throw error;
      return expr.k === "col" ? (d.row[expr.name] ?? null) : null;
    }
  }

  private aliasHasColumn(jr: JoinedRow, name: string): boolean {
    for (const rec of jr.values()) if (name in rec) return true;
    return false;
  }

  private outputColumns(stmt: SelectStmt, aliasCols: Map<string, string[]>): string[] {
    const cols: string[] = [];
    for (const it of stmt.items) {
      if (it.star) {
        for (const list of aliasCols.values()) cols.push(...list);
      } else if (it.starQualifier) {
        cols.push(...(aliasCols.get(it.starQualifier) ?? []));
      } else if (it.expr) {
        cols.push(it.alias ?? inferColName(it.expr));
      }
    }
    return dedupeNames(cols);
  }

  private projectRow(
    items: SelectItem[],
    jr: JoinedRow,
    params: unknown[],
    aliasCols: Map<string, string[]>,
  ): Record<string, unknown> {
    // Collect (name, value) in projection order, then dedupe names so two
    // same-named projections can't collapse onto one object key (see dedupeNames).
    const names: string[] = [];
    const values: unknown[] = [];
    for (const it of items) {
      if (it.star) {
        for (const [alias, list] of aliasCols) {
          const rec = jr.get(alias) ?? {};
          for (const c of list) { names.push(c); values.push(rec[c]); }
        }
      } else if (it.starQualifier) {
        const rec = jr.get(it.starQualifier) ?? {};
        for (const c of aliasCols.get(it.starQualifier) ?? []) { names.push(c); values.push(rec[c]); }
      } else if (it.expr) {
        names.push(it.alias ?? inferColName(it.expr));
        values.push(this.evalExpr(it.expr, jr, params));
      }
    }
    const unique = dedupeNames(names);
    const row: Record<string, unknown> = {};
    for (let i = 0; i < unique.length; i++) row[unique[i]] = values[i];
    return row;
  }

  private projectAggregate(
    stmt: SelectStmt,
    joined: JoinedRow[],
    params: unknown[],
    aliasCols: Map<string, string[]>,
  ): { out: Record<string, unknown>[]; columns: string[]; outGroups: JoinedRow[][] } {
    const columns = dedupeNames(stmt.items.map((it) => it.alias ?? (it.expr ? inferColName(it.expr) : "?column?")));

    const own = (e: ColumnName): string | undefined => columnsNamed(e, aliasCols).map(columnText)[0];
    const isOuter = (e: ColumnName): boolean => this.subqueryOuter.some((jr) => this.lookupColumn(e, jr) !== COLUMN_ABSENT);
    const groupExprs = stmt.groupBy.map((g) => groupedExpr(g, stmt.items, (e) => own(e) !== undefined || isOuter(e)));

    // In aggregate mode every column reference must be covered by a GROUP BY
    // expression or sit inside an aggregate — PG rejects `SELECT name, count(*)`
    // without `GROUP BY name`. Validate up front instead of silently reading a
    // representative row (`group[0]`), which returns a stable but wrong answer.
    // An entry counts as it is written too. `SELECT a + 1 AS n, n AS m … GROUP BY n`
    // can't work, and that is still said when there is a row to work it out for.
    const groupKeys = new Set([...groupExprs, ...stmt.groupBy].map(exprKey));
    const groupColumns = new Set(groupExprs.map((g) => (g.k === "col" ? own(g) : undefined)));
    const assertGrouped = (e: Expr): void => {
      if (groupKeys.has(exprKey(e))) return; // the whole expr is a grouping key
      switch (e.k) {
        case "col": {
          // `customer` and `i.customer` can be one column. And a column of the
          // query around this one is the same for the whole group.
          const column = own(e);
          if (column === undefined ? isOuter(e) : groupColumns.has(column)) return;
          throw ungroupedColumn(e);
        }
        case "func":
          if (AGG_FUNCS.has(e.name)) return; // an aggregate collapses the group
          e.args.forEach(assertGrouped);
          if (e.filter) assertGrouped(e.filter);
          return;
        case "unary":
        case "not":
        case "is":
        case "cast":
          assertGrouped(e.e);
          return;
        case "binary":
        case "json":
          assertGrouped(e.l);
          assertGrouped(e.r);
          return;
        case "in":
          assertGrouped(e.e);
          (e.list ?? []).forEach(assertGrouped);
          return;
        case "between":
          assertGrouped(e.e);
          assertGrouped(e.lo);
          assertGrouped(e.hi);
          return;
        case "case":
          if (e.operand) assertGrouped(e.operand);
          for (const w of e.whens) {
            assertGrouped(w.when);
            assertGrouped(w.then);
          }
          if (e.els) assertGrouped(e.els);
          return;
        default:
          return; // literals, params, star, subquery, exists — not column refs
      }
    };
    for (const it of stmt.items) if (it.expr) assertGrouped(it.expr);
    if (stmt.having) assertGrouped(stmt.having);

    // group rows
    let groups: JoinedRow[][];
    if (groupExprs.length === 0) {
      groups = [joined]; // single group (even when empty → one aggregate row)
    } else {
      const map = new Map<string, JoinedRow[]>();
      const order: string[] = [];
      for (const jr of joined) {
        const key = stableKey(groupExprs.map((g) => this.evalExpr(g, jr, params)));
        if (!map.has(key)) {
          map.set(key, []);
          order.push(key);
        }
        map.get(key)!.push(jr);
      }
      groups = order.map((k) => map.get(k)!);
    }

    const out: Record<string, unknown>[] = [];
    const outGroups: JoinedRow[][] = [];
    for (const group of groups) {
      if (stmt.having && !this.holds(this.evalAggExpr(stmt.having, group, params))) continue;
      const row: Record<string, unknown> = {};
      const vals = stmt.items.map((it) => {
        if (!it.expr) throw new Error("MemoryBackend: '*' is not valid in an aggregate select");
        return this.evalAggExpr(it.expr, group, params);
      });
      // `columns` is already deduped in projection order — key the row by it so
      // aggregate rows and their field names stay in lockstep.
      for (let i = 0; i < columns.length; i++) row[columns[i]] = vals[i];
      out.push(row);
      outGroups.push(group); // parallel to `out`, for ORDER BY over the group
    }
    return { out, columns, outGroups };
  }

  // ── FROM resolution ───────────────────────────────────────────────────────

  private resolveFrom(
    item: FromItem,
    params: unknown[],
    ctes: Map<string, RowSet>,
  ): Source {
    if (item.kind === "subquery") {
      const rs = this.execSelect(item.select, params, ctes);
      return { alias: item.alias, columns: rs.columns, rows: rs.rows };
    }
    if (item.kind === "infoschema") {
      if (item.which === "tables") {
        return { alias: item.alias, columns: INFO_TABLE_COLUMNS, rows: this.infoSchemaTableRows() };
      }
      return { alias: item.alias, columns: INFO_COLUMNS, rows: this.infoSchemaColumnRows() };
    }
    // CTE shadows a real table of the same name
    const cte = ctes.get(item.name);
    if (cte) return { alias: item.alias, columns: cte.columns, rows: cte.rows };
    const table = this.getTable(item.name);
    return {
      alias: item.alias,
      columns: table.columns.map((c) => c.name),
      rows: table.rows,
    };
  }

  /**
   * The rows of a subquery's table that its WHERE can keep, when one of the
   * conditions is that a column equals something from the query around it.
   * Undefined when they all have to be tried.
   */
  private correlatedRows(stmt: SelectStmt, base: Source): Record<string, unknown>[] | undefined {
    if (this.subqueryOuter.length === 0 || stmt.joins.length > 0 || base.rows.length === 0) return undefined;
    const sources = new Map([[base.alias, base.columns]]);
    for (const { l, r } of equalities(stmt.where)) {
      for (const [own, other] of [[l, r], [r, l]]) {
        const [column, ...more] = columnsNamed(own, sources);
        if (!column || more.length > 0 || columnsNamed(other, sources).length > 0) continue;
        const index = this.rowIndex(base.rows, column.name);
        const places = index && this.placesOf(this.resolveColumn(other, new Map()), index);
        if (places) return places.map((i) => base.rows[i]);
      }
    }
    return undefined;
  }

  /**
   * Which right rows to try for a left row, when one of the conditions in ON is
   * `a.x = b.y`. The rest of them can't match, and leaving them out saves
   * comparing every pair. Undefined when they all have to be tried.
   */
  private joinPlaces(right: Source, on: Expr | undefined, leftCols: Map<string, string[]>): ((left: JoinedRow) => readonly number[] | undefined) | undefined {
    if (right.rows.length === 0) return undefined;
    const sources = new Map([...leftCols, [right.alias, right.columns] as const]);
    for (const { l, r } of equalities(on)) {
      for (const [own, other] of [[l, r], [r, l]]) {
        const [column, ...more] = columnsNamed(own, sources);
        const from = columnsNamed(other, sources);
        if (!column || more.length > 0 || column.table !== right.alias || from.length !== 1 || from[0].table === right.alias) continue;
        const index = this.rowIndex(right.rows, column.name);
        if (index) return (left) => this.placesOf(this.resolveColumn(other, left), index);
      }
    }
    return undefined;
  }

  /** Where each value of a column stands. Undefined when looking a value up could miss a row that compares as equal. */
  private rowIndex(rows: Record<string, unknown>[], column: string): RowIndex | undefined {
    if (!this.indexes) return undefined;
    let columns = this.indexes.get(rows);
    if (!columns) this.indexes.set(rows, (columns = new Map()));
    let index = columns.get(column);
    if (index === undefined) columns.set(column, (index = this.buildIndex(rows, column)));
    return index ?? undefined;
  }

  private buildIndex(rows: Record<string, unknown>[], column: string): RowIndex | null {
    const index: RowIndex = { type: undefined, places: new Map() };
    for (const [i, row] of rows.entries()) {
      const v = row[column];
      if (v === null || (v === undefined && column in row)) continue; // NULL equals nothing
      index.type ??= typeof v;
      // Text and a number can be equal, and so can two objects, so a look-up is only right for a column of one plain type.
      if (typeof v !== index.type || (typeof v !== "string" && typeof v !== "number")) return null;
      const key = this.indexKey(v);
      const places = index.places.get(key);
      if (places) places.push(i);
      else index.places.set(key, [i]);
    }
    return index;
  }

  /** Two texts, or two numbers, are equal when these are the same. */
  private indexKey(v: string | number): string | number {
    return (this.options.strict ? readMoment(v)?.ms : undefined) ?? v;
  }

  private placesOf(v: unknown, { type, places }: RowIndex): readonly number[] | undefined {
    if (v === null || v === undefined || type === undefined) return [];
    if (typeof v !== type) return undefined;
    return places.get(this.indexKey(v as string | number)) ?? [];
  }

  private applyJoin(
    left: JoinedRow[],
    right: Source,
    join: JoinClause,
    params: unknown[],
    leftCols: Map<string, string[]>,
  ): JoinedRow[] {
    const result: JoinedRow[] = [];
    const rightNull: Record<string, unknown> = {};
    for (const c of right.columns) rightNull[c] = null;
    const keepLeftUnmatched = join.type === "left" || join.type === "full";
    const keepRightUnmatched = join.type === "right" || join.type === "full";
    const rightMatched = new Array<boolean>(right.rows.length).fill(false);
    const everywhere = right.rows.map((_, i) => i);
    const places = join.type === "cross" ? undefined : this.joinPlaces(right, join.on, leftCols);

    for (const ljr of left) {
      const tried = places?.(ljr) ?? everywhere;
      this.countRead(tried.length);
      let matched = false;
      for (const ri of tried) {
        const merged: JoinedRow = new Map(ljr);
        merged.set(right.alias, right.rows[ri]);
        if (join.type === "cross" || !join.on || this.holds(this.evalExpr(join.on, merged, params))) {
          result.push(merged);
          matched = true;
          rightMatched[ri] = true;
        }
      }
      if (!matched && keepLeftUnmatched) {
        const merged: JoinedRow = new Map(ljr);
        merged.set(right.alias, rightNull);
        result.push(merged);
      }
    }

    if (keepRightUnmatched) {
      const leftNull = this.nullLeftTemplate(left, leftCols);
      right.rows.forEach((rrow, ri) => {
        if (rightMatched[ri]) return;
        const merged: JoinedRow = new Map(leftNull);
        merged.set(right.alias, rrow);
        result.push(merged);
      });
    }
    return result;
  }

  /**
   * A JoinedRow with every existing left alias/column set to null (for RIGHT/FULL unmatched rows).
   * By default the columns come from the first left row, so without one they are missing. With `strict` they are always there.
   */
  private nullLeftTemplate(left: JoinedRow[], leftCols: Map<string, string[]>): JoinedRow {
    const tmpl: JoinedRow = new Map();
    const sources = this.options.strict
      ? [...leftCols]
      : [...(left[0] ?? [])].map(([alias, rec]) => [alias, Object.keys(rec)] as const);
    for (const [alias, columns] of sources) {
      const nullRec: Record<string, unknown> = {};
      for (const c of columns) nullRec[c] = null;
      tmpl.set(alias, nullRec);
    }
    return tmpl;
  }

  private infoSchemaColumnRows(): Record<string, unknown>[] {
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    const rowFor = (
      table: string,
      c: { name: string; type: string; nullable?: boolean; description?: string },
      i: number,
    ) => ({
      table_catalog: "memory",
      table_schema: "public",
      table_name: table,
      column_name: c.name,
      data_type: c.type,
      ordinal_position: i + 1,
      is_nullable: c.nullable === false ? "NO" : "YES",
      column_default: null,
      description: c.description ?? null,
    });
    for (const t of this.tables.values()) {
      seen.add(t.name);
      t.columns.forEach((c, i) => rows.push(rowFor(t.name, c, i)));
    }
    // Virtual / foreign tables contributed by a higher layer (e.g. the database
    // emulator's resource catalog). Skip any already materialized in `tables`.
    for (const t of this.catalogProvider?.() ?? []) {
      if (seen.has(t.name)) continue;
      t.columns.forEach((c, i) => rows.push(rowFor(t.name, c, i)));
    }
    return rows;
  }

  private infoSchemaTableRows(): Record<string, unknown>[] {
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const t of this.tables.values()) {
      seen.add(t.name);
      rows.push({
        table_catalog: "memory",
        table_schema: "public",
        table_name: t.name,
        table_type: "BASE TABLE",
      });
    }
    for (const t of this.catalogProvider?.() ?? []) {
      if (seen.has(t.name)) continue;
      rows.push({
        table_catalog: "memory",
        table_schema: "public",
        table_name: t.name,
        table_type: "BASE TABLE",
      });
    }
    return rows;
  }

  // ── window functions ────────────────────────────────────────────────────────

  private collectWindowFuncs(items: SelectItem[]): Array<Extract<Expr, { k: "func" }>> {
    const found: Array<Extract<Expr, { k: "func" }>> = [];
    const seen = new Set<Expr>();
    const visit = (e: Expr) => {
      if (e.k === "func" && e.over && !seen.has(e)) {
        seen.add(e);
        found.push(e);
      }
    };
    for (const it of items) if (it.expr) walkExpr(it.expr, visit);
    return found;
  }

  /** Precompute each window function's value for every joined row. */
  private computeWindows(
    fns: Array<Extract<Expr, { k: "func" }>>,
    joined: JoinedRow[],
    params: unknown[],
  ): Map<Expr, unknown[]> {
    const result = new Map<Expr, unknown[]>();
    const n = joined.length;
    for (const fn of fns) {
      const spec = fn.over!;
      const values = new Array<unknown>(n).fill(null);
      const parts = new Map<string, number[]>();
      const order: string[] = [];
      for (let i = 0; i < n; i++) {
        const key = stableKey(spec.partitionBy.map((e) => this.evalExpr(e, joined[i], params)));
        if (!parts.has(key)) {
          parts.set(key, []);
          order.push(key);
        }
        parts.get(key)!.push(i);
      }
      for (const pk of order) {
        let idxs = parts.get(pk)!;
        if (spec.orderBy.length > 0) {
          idxs = idxs.slice().sort((a, b) => {
            for (const o of spec.orderBy) {
              const c = this.compare(
                this.evalExpr(o.expr, joined[a], params),
                this.evalExpr(o.expr, joined[b], params),
              );
              if (c !== 0) return o.dir === "desc" ? -c : c;
            }
            return a - b; // stable
          });
        }
        this.computeWindowOverPartition(fn, idxs, joined, params, values);
      }
      result.set(fn, values);
    }
    return result;
  }

  private computeWindowOverPartition(
    fn: Extract<Expr, { k: "func" }>,
    idxs: number[],
    joined: JoinedRow[],
    params: unknown[],
    values: unknown[],
  ): void {
    const name = fn.name;
    const ordered = fn.over!.orderBy.length > 0;
    const orderKey = (i: number) => fn.over!.orderBy.map((o) => this.evalExpr(o.expr, joined[i], params));
    const sameKey = (a: unknown[], b: unknown[]) => stableKey(a) === stableKey(b);

    if (name === "row_number") {
      idxs.forEach((rowIdx, p) => (values[rowIdx] = p + 1));
      return;
    }
    if (name === "rank" || name === "dense_rank") {
      let rank = 0;
      let dense = 0;
      let prev: unknown[] | null = null;
      idxs.forEach((rowIdx, p) => {
        const k = orderKey(rowIdx);
        if (prev === null || !sameKey(prev, k)) {
          dense += 1;
          rank = p + 1;
        }
        prev = k;
        values[rowIdx] = name === "rank" ? rank : dense;
      });
      return;
    }
    if (name === "lag" || name === "lead") {
      const off = fn.args[1] ? Math.trunc(num(this.evalExpr(fn.args[1], joined[idxs[0]], params))) : 1;
      idxs.forEach((rowIdx, p) => {
        const tgt = name === "lag" ? p - off : p + off;
        values[rowIdx] =
          tgt >= 0 && tgt < idxs.length
            ? this.evalExpr(fn.args[0], joined[idxs[tgt]], params)
            : fn.args[2]
              ? this.evalExpr(fn.args[2], joined[rowIdx], params)
              : null;
      });
      return;
    }
    if (name === "first_value") {
      const v = idxs.length ? this.evalExpr(fn.args[0], joined[idxs[0]], params) : null;
      idxs.forEach((rowIdx) => (values[rowIdx] = v));
      return;
    }
    if (AGG_FUNCS.has(name)) {
      if (!ordered) {
        const v = this.aggregate(name, fn, idxs.map((i) => joined[i]), params);
        idxs.forEach((rowIdx) => (values[rowIdx] = v));
      } else {
        // Running aggregate: frame = unbounded preceding … current row (peers share a value).
        for (let p = 0; p < idxs.length; ) {
          let end = p;
          const kp = orderKey(idxs[p]);
          while (end + 1 < idxs.length && sameKey(orderKey(idxs[end + 1]), kp)) end++;
          const v = this.aggregate(name, fn, idxs.slice(0, end + 1).map((i) => joined[i]), params);
          for (let q = p; q <= end; q++) values[idxs[q]] = v;
          p = end + 1;
        }
      }
      return;
    }
    throw new Error(`MemoryBackend: unsupported window function '${name}()'`);
  }

  // ── expression evaluation ───────────────────────────────────────────────────

  private evalExpr(expr: Expr, jr: JoinedRow, params: unknown[]): unknown {
    switch (expr.k) {
      case "num":
        return expr.v;
      case "str":
        return expr.v;
      case "bool":
        return expr.v;
      case "null":
        return null;
      case "star":
        return null;
      case "param":
        return bindParam(expr.i, params);
      case "col":
        return this.resolveColumn(expr, jr);
      case "interval":
        return { [INTERVAL]: true, months: expr.months, ms: expr.ms } as IntervalVal;
      case "cast":
        return this.cast(this.evalExpr(expr.e, jr, params), expr.type);
      case "json": {
        const base = jsonValue(this.evalExpr(expr.l, jr, params));
        const key = this.evalExpr(expr.r, jr, params);
        const v = jsonAccess(base, key);
        return expr.op === "->>" ? (v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v)) : v ?? null;
      }
      case "unary": {
        const v = this.evalExpr(expr.e, jr, params);
        return v === null || v === undefined ? null : this.checkNumber(-num(v), "a minus sign", [v]);
      }
      case "not": {
        const v = this.evalExpr(expr.e, jr, params);
        return v === null || v === undefined ? null : !this.holds(v);
      }
      case "is": {
        const v = this.evalExpr(expr.e, jr, params);
        const isNull = v === null || v === undefined;
        return expr.negated ? !isNull : isNull;
      }
      case "in": {
        const v = this.evalExpr(expr.e, jr, params);
        let items: unknown[];
        if (expr.sub) {
          const rs = this.execSubquery(expr.sub, jr, params);
          const c = rs.columns[0];
          items = rs.rows.map((row) => row[c]);
        } else {
          items = (expr.list ?? []).map((el) => this.evalExpr(el, jr, params));
        }
        return evalInList(v, items, expr.negated, (a, b) => this.equal(a, b));
      }
      case "between": {
        const v = this.evalExpr(expr.e, jr, params);
        const lo = this.evalExpr(expr.lo, jr, params);
        const hi = this.evalExpr(expr.hi, jr, params);
        if (v === null || v === undefined || lo === null || lo === undefined || hi === null || hi === undefined) return null;
        const inRange = this.compareStrictly(v, lo) >= 0 && this.compareStrictly(v, hi) <= 0;
        return expr.negated ? !inRange : inRange;
      }
      case "case":
        return this.evalCase(expr, (e) => this.evalExpr(e, jr, params));
      case "subquery": {
        const rs = this.execSubquery(expr.select, jr, params);
        if (rs.rows.length === 0) return null;
        if (rs.rows.length > 1) {
          throw new Error("MemoryBackend: more than one row returned by a scalar subquery");
        }
        return rs.rows[0][rs.columns[0]] ?? null;
      }
      case "exists":
        return this.execSubquery(expr.select, jr, params).rows.length > 0;
      case "func":
        // Window functions are precomputed per row; look up by AST identity.
        if (expr.over && this.currentWindow) {
          const vals = this.currentWindow.vals.get(expr);
          if (vals) return vals[this.currentWindow.index];
        }
        return this.evalScalarFunc(expr, jr, params);
      case "binary":
        return this.evalBinary(expr, jr, params);
    }
  }

  /**
   * Whether a condition holds. With `strict` it has to be true, false or NULL.
   * By default the text 'true' counts as false here, which nobody would notice.
   */
  private holds(v: unknown): boolean {
    if (this.options.strict && v !== null && v !== undefined && typeof v !== "boolean") {
      throw new Error(`MemoryBackend: a condition has to be true or false, and this one is ${showValue(v)}`);
    }
    return truthy(v);
  }

  /** SQL three-valued AND and OR, which leave the right side alone when the left one settles it. */
  private evalLogic(expr: { op: string; l: Expr; r: Expr }, ev: (e: Expr) => unknown): boolean | null {
    const settles = expr.op === "or";
    const l = ev(expr.l);
    if (l !== null && l !== undefined && this.holds(l) === settles) return settles;
    const r = ev(expr.r);
    if (r !== null && r !== undefined && this.holds(r) === settles) return settles;
    return l === null || r === null || l === undefined || r === undefined ? null : !settles;
  }

  /** CASE evaluation shared by row-level and group-level evaluators. */
  private evalCase(
    expr: { operand?: Expr; whens: Array<{ when: Expr; then: Expr }>; els?: Expr },
    ev: (e: Expr) => unknown,
  ): unknown {
    if (expr.operand !== undefined) {
      const op = ev(expr.operand);
      for (const w of expr.whens) if (this.equal(op, ev(w.when))) return ev(w.then);
    } else {
      for (const w of expr.whens) if (this.holds(ev(w.when))) return ev(w.then);
    }
    return expr.els !== undefined ? ev(expr.els) : null;
  }

  private resolveColumn(expr: { table?: string; name: string }, jr: JoinedRow): unknown {
    const here = this.lookupColumn(expr, jr);
    if (here !== COLUMN_ABSENT) return here;
    // Correlated subquery: walk enclosing scopes outermost-last.
    for (let i = this.subqueryOuter.length - 1; i >= 0; i--) {
      const outer = this.lookupColumn(expr, this.subqueryOuter[i]);
      if (outer !== COLUMN_ABSENT) return outer;
    }
    // Absent in every scope ⇒ error like Postgres, rather than silently yielding
    // NULL (which turned a typo'd column into a confident wrong answer).
    const q = expr.table ? `${expr.table}.${expr.name}` : expr.name;
    throw new Error(`MemoryBackend: column "${q}" does not exist`);
  }

  /** Resolve a column in one scope, returning {@link COLUMN_ABSENT} if not present. */
  private lookupColumn(expr: { table?: string; name: string }, jr: JoinedRow): unknown {
    if (expr.table) {
      const rec = jr.get(expr.table);
      if (rec) {
        const k = ciKey(rec, expr.name);
        if (k !== undefined) return rec[k];
      }
      for (const [alias, r] of jr) {
        if (alias.toLowerCase() === expr.table.toLowerCase()) {
          const k = ciKey(r, expr.name);
          if (k !== undefined) return r[k];
        }
      }
      return COLUMN_ABSENT;
    }
    // Exact match first (fast path + unambiguous), then a case-insensitive pass.
    for (const rec of jr.values()) {
      if (Object.prototype.hasOwnProperty.call(rec, expr.name)) return rec[expr.name];
    }
    for (const rec of jr.values()) {
      const k = ciKey(rec, expr.name);
      if (k !== undefined) return rec[k];
    }
    return COLUMN_ABSENT;
  }

  /** Run a subquery with `jr` pushed as its correlation scope. */
  private execSubquery(select: SelectStmt, jr: JoinedRow, params: unknown[]): RowSet {
    // The same subquery can stand under other CTEs of the same name, so what it gave is kept by those it saw.
    const ctes = this.currentCtes;
    let known = this.standalone?.get(ctes);
    if (this.standalone && !known) this.standalone.set(ctes, (known = new Map()));
    const kept = known?.get(select);
    if (kept) return kept;
    this.subqueryOuter.push(jr);
    try {
      const result = this.execSelect(select, params, ctes);
      if (kept === undefined) known?.set(select, this.standsAlone(select, ctes) ? result : null);
      return result;
    } finally {
      this.subqueryOuter.pop();
    }
  }

  /** Whether a subquery takes nothing from the query around it, so that it gives the same for every row there. */
  private standsAlone(select: SelectStmt, ctes: Map<string, RowSet>): boolean {
    try {
      new Inspector([...this.tables.values()]).inspect(select, new Map([...ctes].map(([name, { columns }]) => [name, columns])));
      return true;
    } catch {
      // Either a name is from further out, or the check is stricter than the engine. Running it each time is right for both.
      return false;
    }
  }

  private evalBinary(expr: { op: string; l: Expr; r: Expr }, jr: JoinedRow, params: unknown[]): unknown {
    if (expr.op === "and" || expr.op === "or") return this.evalLogic(expr, (e) => this.evalExpr(e, jr, params));
    return this.applyBinary(expr.op, this.evalExpr(expr.l, jr, params), this.evalExpr(expr.r, jr, params));
  }

  /** Any operator but AND and OR, on values already worked out. */
  private applyBinary(op: string, l: unknown, r: unknown): unknown {
    const nullish = l === null || l === undefined || r === null || r === undefined;
    switch (op) {
      // Comparisons with a NULL operand are UNKNOWN (NULL), not true/false.
      case "=":
        return nullish ? null : this.equal(l, r);
      case "<>":
        return nullish ? null : !this.equal(l, r);
      case "<":
      case "<=":
      case ">":
      case ">=": {
        if (nullish) return null;
        const c = this.compareStrictly(l, r);
        return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
      }
      case "like":
      case "ilike":
        return nullish ? null : likeMatch(this.textOf(l), String(r), op === "ilike");
      case "~":
      case "~*":
      case "!~":
      case "!~*": {
        if (nullish) return null;
        const m = new RegExp(String(r), op.includes("*") ? "i" : "").test(this.textOf(l));
        return op.startsWith("!") ? !m : m;
      }
      // IS [NOT] DISTINCT FROM — null-safe: NULLs are comparable, only one-sided NULL is "distinct".
      case "isdistinct":
      case "isnotdistinct": {
        const an = l === null || l === undefined;
        const bn = r === null || r === undefined;
        const distinct = an !== bn ? true : an && bn ? false : !this.equal(l, r);
        return op === "isdistinct" ? distinct : !distinct;
      }
      // Arithmetic with a NULL operand is NULL (never NaN); non-numeric text throws.
      case "+":
      case "-":
      case "*":
      case "/":
      case "%": {
        if (nullish) return null;
        // Interval arithmetic: date ± interval → date; interval ± interval → interval.
        if ((op === "+" || op === "-") && (isInterval(l) || isInterval(r))) {
          if (isInterval(l) && isInterval(r)) {
            const s = op === "-" ? -1 : 1;
            return { [INTERVAL]: true, months: l.months + s * r.months, ms: l.ms + s * r.ms } as IntervalVal;
          }
          if (isInterval(r)) return this.addInterval(l, r, op === "-" ? -1 : 1);
          if (op === "+") return this.addInterval(r, l as IntervalVal, 1);
          throw new Error("MemoryBackend: cannot subtract a timestamp from an interval");
        }
        const days = this.options.strict ? dayArithmetic(op, l, r) : undefined;
        if (days !== undefined) return days;
        assertNumeric(l, op);
        assertNumeric(r, op);
        const ln = num(l);
        const rn = num(r);
        if ((op === "/" || op === "%") && rn === 0) throw new Error("MemoryBackend: division by zero");
        return op === "+" ? ln + rn : op === "-" ? ln - rn : op === "*" ? ln * rn : op === "/" ? ln / rn : ln % rn;
      }
      // `||` concatenation propagates NULL (unlike the concat() function).
      case "||":
        return nullish ? null : this.textOf(l) + this.textOf(r);
      default:
        throw new Error(`MemoryBackend: unsupported operator '${op}'`);
    }
  }

  private evalScalarFunc(expr: { name: string; args: Expr[]; star?: boolean }, jr: JoinedRow, params: unknown[]): unknown {
    const name = expr.name;
    if (AGG_FUNCS.has(name)) {
      // An aggregate used in a non-aggregate context → evaluate over the single row.
      return this.aggregate(name, expr, [jr], params);
    }
    const a = expr.args.map((e) => this.evalExpr(e, jr, params));
    return this.applyScalarFunc(name, a);
  }

  /** Apply a non-aggregate scalar function to its already-evaluated arguments. */
  private applyScalarFunc(name: string, args: unknown[]): unknown {
    if (!SCALAR_FUNCS.has(name)) throw unsupportedFunction(name);
    const given = this.options.strict && TEXT_FUNCS.has(name)
      ? args.map((arg) => (typeof arg === "object" && arg !== null ? this.textOf(arg) : arg))
      : args;
    return this.checkNumber(this.scalarFunc(name, given), `${name}()`, args);
  }

  /** A value as text. With `strict`, JSON is written as JSON and not as `[object Object]`. */
  private textOf(v: unknown): string {
    return this.options.strict && typeof v === "object" && v !== null && !isInterval(v) ? JSON.stringify(v) : String(v);
  }

  private scalarFunc(name: string, a: unknown[]): unknown {
    switch (name) {
      case "now":
      case "current_timestamp":
      case "current_time":
        return this.now();
      case "current_date":
        return this.now().slice(0, 10);
      case "current_user":
      case "session_user":
      case "current_schema":
        return name === "current_schema" ? "public" : "memory";
      case "date_trunc": {
        if (a[0] == null || a[1] == null) return null;
        const d = this.readTime(a[1]);
        const [Y, Mo, D, H, Mi] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()];
        const field = String(a[0]).toLowerCase();
        const at = (...p: number[]) => new Date(Date.UTC(p[0], p[1] ?? 0, p[2] ?? 1, p[3] ?? 0, p[4] ?? 0, 0, 0)).toISOString();
        switch (field) {
          case "year": return at(Y);
          case "month": return at(Y, Mo);
          case "day": return at(Y, Mo, D);
          case "hour": return at(Y, Mo, D, H);
          case "minute": return at(Y, Mo, D, H, Mi);
          default: throw unsupportedField("date_trunc", field);
        }
      }
      case "date_part":
      case "extract": {
        if (a[0] == null || a[1] == null) return null;
        const d = this.readTime(a[1]);
        const field = String(a[0]).toLowerCase();
        switch (field) {
          case "year": return d.getUTCFullYear();
          case "month": return d.getUTCMonth() + 1;
          case "day": return d.getUTCDate();
          case "hour": return d.getUTCHours();
          case "minute": return d.getUTCMinutes();
          case "second": return d.getUTCSeconds();
          case "dow": return d.getUTCDay();
          case "quarter": return Math.floor(d.getUTCMonth() / 3) + 1;
          default: throw unsupportedField("date_part", field);
        }
      }
      case "coalesce":
        return a.find((v) => v !== null && v !== undefined) ?? null;
      case "lower":
        return a[0] === null || a[0] === undefined ? null : String(a[0]).toLowerCase();
      case "upper":
        return a[0] === null || a[0] === undefined ? null : String(a[0]).toUpperCase();
      case "length":
        return a[0] === null || a[0] === undefined ? null : String(a[0]).length;
      case "abs":
        return a[0] == null ? null : Math.abs(num(a[0]));
      case "concat":
        return a.map((v) => (v === null || v === undefined ? "" : String(v))).join("");
      // ── numeric ──
      case "round": {
        if (a[0] == null) return null;
        const f = Math.pow(10, a[1] != null ? Math.trunc(num(a[1])) : 0);
        return Math.round(num(a[0]) * f) / f;
      }
      case "trunc": {
        if (a[0] == null) return null;
        const f = Math.pow(10, a[1] != null ? Math.trunc(num(a[1])) : 0);
        return Math.trunc(num(a[0]) * f) / f;
      }
      case "floor":
        return a[0] == null ? null : Math.floor(num(a[0]));
      case "ceil":
      case "ceiling":
        return a[0] == null ? null : Math.ceil(num(a[0]));
      case "sign":
        return a[0] == null ? null : Math.sign(num(a[0]));
      case "sqrt":
        return a[0] == null ? null : Math.sqrt(num(a[0]));
      case "power":
      case "pow":
        return a[0] == null || a[1] == null ? null : Math.pow(num(a[0]), num(a[1]));
      case "mod":
        return a[0] == null || a[1] == null ? null : num(a[0]) % num(a[1]);
      case "greatest": {
        const vals = a.filter((v) => v !== null && v !== undefined);
        return vals.length ? vals.reduce((m, v) => (this.compare(v, m) > 0 ? v : m)) : null;
      }
      case "least": {
        const vals = a.filter((v) => v !== null && v !== undefined);
        return vals.length ? vals.reduce((m, v) => (this.compare(v, m) < 0 ? v : m)) : null;
      }
      case "nullif":
        return this.equal(a[0], a[1]) ? null : a[0];
      // ── string ──
      case "trim":
      case "btrim":
        return a[0] == null ? null : stripChars(String(a[0]), a[1] != null ? String(a[1]) : " \t\n\r", true, true);
      case "ltrim":
        return a[0] == null ? null : stripChars(String(a[0]), a[1] != null ? String(a[1]) : " \t\n\r", true, false);
      case "rtrim":
        return a[0] == null ? null : stripChars(String(a[0]), a[1] != null ? String(a[1]) : " \t\n\r", false, true);
      case "substr":
      case "substring": {
        if (a[0] == null) return null;
        const s = String(a[0]);
        const start = Math.max(0, (a[1] != null ? Math.trunc(num(a[1])) : 1) - 1); // 1-indexed
        return a.length > 2 && a[2] != null
          ? s.slice(start, start + Math.max(0, Math.trunc(num(a[2]))))
          : s.slice(start);
      }
      case "replace": {
        if (a[0] == null) return null;
        const from = String(a[1] ?? "");
        return from === "" ? String(a[0]) : String(a[0]).split(from).join(String(a[2] ?? ""));
      }
      case "strpos":
        return a[0] == null || a[1] == null ? null : String(a[0]).indexOf(String(a[1])) + 1;
      case "position":
        return a[0] == null || a[1] == null ? null : String(a[1]).indexOf(String(a[0])) + 1;
      case "char_length":
      case "character_length":
        return a[0] == null ? null : String(a[0]).length;
      case "left": {
        if (a[0] == null || a[1] == null) return null;
        const s = String(a[0]);
        const n = Math.trunc(num(a[1]));
        return n >= 0 ? s.slice(0, n) : s.slice(0, Math.max(0, s.length + n));
      }
      case "right": {
        if (a[0] == null || a[1] == null) return null;
        const s = String(a[0]);
        const n = Math.trunc(num(a[1]));
        return n >= 0 ? s.slice(Math.max(0, s.length - n)) : s.slice(Math.min(s.length, -n));
      }
      case "initcap":
        return a[0] == null ? null : String(a[0]).replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\B\w/g, (c) => c.toLowerCase());
      case "reverse":
        return a[0] == null ? null : [...String(a[0])].reverse().join("");
      case "repeat":
        return a[0] == null || a[1] == null ? null : String(a[0]).repeat(Math.max(0, Math.trunc(num(a[1]))));
      case "lpad":
      case "rpad": {
        if (a[0] == null || a[1] == null) return null;
        const s = String(a[0]);
        const len = Math.trunc(num(a[1]));
        const fill = a[2] != null ? String(a[2]) : " ";
        if (len <= s.length || fill === "") return s.slice(0, Math.max(0, len));
        let pad = "";
        while (pad.length < len - s.length) pad += fill;
        pad = pad.slice(0, len - s.length);
        return name === "lpad" ? pad + s : s + pad;
      }
      case "split_part": {
        if (a[0] == null || a[1] == null || a[2] == null) return null;
        const parts = String(a[0]).split(String(a[1]));
        const idx = Math.trunc(num(a[2]));
        return (idx > 0 ? parts[idx - 1] : parts[parts.length + idx]) ?? "";
      }
      case "concat_ws": {
        const sep = a[0] == null ? "" : String(a[0]);
        return a.slice(1).filter((v) => v !== null && v !== undefined).map((v) => String(v)).join(sep);
      }
      case "make_date":
        return `${String(Math.trunc(num(a[0]))).padStart(4, "0")}-${String(Math.trunc(num(a[1]))).padStart(2, "0")}-${String(Math.trunc(num(a[2]))).padStart(2, "0")}`;
      case "to_char": {
        if (a[0] == null || a[1] == null) return null;
        const d = this.options.strict ? this.readTime(a[0]) : new Date(String(a[0]));
        if (Number.isNaN(d.getTime())) return String(a[0]); // numeric to_char: best-effort passthrough
        const p2 = (n: number) => String(n).padStart(2, "0");
        const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const DY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        const map: Record<string, string> = {
          YYYY: String(d.getUTCFullYear()),
          YY: String(d.getUTCFullYear()).slice(-2),
          MM: p2(d.getUTCMonth() + 1),
          DD: p2(d.getUTCDate()),
          HH24: p2(d.getUTCHours()),
          HH: p2((d.getUTCHours() % 12) || 12),
          MI: p2(d.getUTCMinutes()),
          SS: p2(d.getUTCSeconds()),
          Month: MONTH[d.getUTCMonth()],
          Mon: MON[d.getUTCMonth()],
          Dy: DY[d.getUTCDay()],
        };
        return String(a[1]).replace(/YYYY|YY|MM|DD|HH24|HH|MI|SS|Month|Mon|Dy/g, (t) => map[t] ?? t);
      }
      case "regexp_replace": {
        if (a[0] == null || a[1] == null) return null;
        const flags = a[3] != null ? String(a[3]) : "";
        const rx = new RegExp(String(a[1]), (flags.includes("g") ? "g" : "") + (flags.includes("i") ? "i" : ""));
        const repl = String(a[2] ?? "").replace(/\\(\d)/g, "$$$1"); // \1 → $1 backrefs
        return String(a[0]).replace(rx, repl);
      }
      default:
        throw unsupportedFunction(name);
    }
  }

  /** Evaluate an expression that may contain aggregates, over a group of rows. */
  private evalAggExpr(expr: Expr, group: JoinedRow[], params: unknown[]): unknown {
    switch (expr.k) {
      case "func":
        if (AGG_FUNCS.has(expr.name)) return this.aggregate(expr.name, expr, group, params);
        // A non-aggregate scalar function whose ARGS may contain aggregates
        // (e.g. COALESCE(SUM(x), 0)): evaluate each arg over the group so any
        // nested aggregate collapses correctly, then apply the scalar function.
        return this.applyScalarFunc(
          expr.name,
          expr.args.map((a) => this.evalAggExpr(a, group, params)),
        );
      case "unary": {
        const v = this.evalAggExpr(expr.e, group, params);
        return v === null || v === undefined ? null : this.checkNumber(-num(v), "a minus sign", [v]);
      }
      case "is": {
        const v = this.evalAggExpr(expr.e, group, params);
        const isNull = v === null || v === undefined;
        return expr.negated ? !isNull : isNull;
      }
      case "in": {
        // A subquery in an IN over a group isn't aggregate-correlated here —
        // evaluate against the group's representative row.
        if (expr.sub) return this.evalExpr(expr, group[0] ?? new Map(), params);
        const v = this.evalAggExpr(expr.e, group, params);
        const items = (expr.list ?? []).map((el) => this.evalAggExpr(el, group, params));
        return evalInList(v, items, expr.negated, (a, b) => this.equal(a, b));
      }
      case "between": {
        const v = this.evalAggExpr(expr.e, group, params);
        const lo = this.evalAggExpr(expr.lo, group, params);
        const hi = this.evalAggExpr(expr.hi, group, params);
        if (v === null || v === undefined || lo === null || lo === undefined || hi === null || hi === undefined) return null;
        const inRange = this.compareStrictly(v, lo) >= 0 && this.compareStrictly(v, hi) <= 0;
        return expr.negated ? !inRange : inRange;
      }
      case "case":
        return this.evalCase(expr, (e) => this.evalAggExpr(e, group, params));
      case "cast":
        return this.cast(this.evalAggExpr(expr.e, group, params), expr.type);
      case "binary": {
        if (expr.op === "and" || expr.op === "or") {
          if (this.options.strict) return this.evalLogic(expr, (e) => this.evalAggExpr(e, group, params));
          const l = this.evalAggExpr(expr.l, group, params);
          const r = this.evalAggExpr(expr.r, group, params);
          return expr.op === "and" ? truthy(l) && truthy(r) : truthy(l) || truthy(r);
        }
        const l = this.evalAggExpr(expr.l, group, params);
        const r = this.evalAggExpr(expr.r, group, params);
        return this.combine(expr.op, l, r);
      }
      case "not": {
        const v = this.evalAggExpr(expr.e, group, params);
        return this.options.strict && (v === null || v === undefined) ? null : !this.holds(v);
      }
      case "json": {
        const base = jsonValue(this.evalAggExpr(expr.l, group, params));
        const key = this.evalAggExpr(expr.r, group, params);
        const v = jsonAccess(base, key);
        return expr.op === "->>" ? (v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v)) : v ?? null;
      }
      default:
        // non-aggregate scalar — evaluate against the group's representative row
        return this.evalExpr(expr, group[0] ?? new Map(), params);
    }
  }

  /** An operator between two values of a group. By default there are fewer than for a row. */
  private combine(op: string, l: unknown, r: unknown): unknown {
    if (this.options.strict) return this.applyBinary(op, l, r);
    const nullish = l === null || l === undefined || r === null || r === undefined;
    switch (op) {
      case "=":
        return nullish ? null : this.equal(l, r);
      case "<>":
        return nullish ? null : !this.equal(l, r);
      case "<":
      case "<=":
      case ">":
      case ">=": {
        if (nullish) return null;
        const c = this.compare(l, r);
        return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
      }
      case "+":
        return nullish ? null : num(l) + num(r);
      case "-":
        return nullish ? null : num(l) - num(r);
      case "*":
        return nullish ? null : num(l) * num(r);
      case "/": {
        if (nullish) return null;
        const d = num(r);
        if (d === 0) throw new Error("MemoryBackend: division by zero");
        return num(l) / d;
      }
      case "%": {
        if (nullish) return null;
        const d = num(r);
        if (d === 0) throw new Error("MemoryBackend: division by zero");
        return num(l) % d;
      }
      case "||":
        return nullish ? null : this.textOf(l) + this.textOf(r);
      default:
        throw new Error(`MemoryBackend: unsupported operator '${op}' in aggregate`);
    }
  }

  private aggregate(
    name: string,
    expr: { args: Expr[]; star?: boolean; filter?: Expr; distinct?: boolean },
    group: JoinedRow[],
    params: unknown[],
  ): unknown {
    // FILTER (WHERE …) restricts which rows of the group the aggregate sees.
    const rows = expr.filter
      ? group.filter((jr) => this.holds(this.evalExpr(expr.filter!, jr, params)))
      : group;
    if (name === "count" && expr.star) return rows.length;

    // Collect the (non-null) argument values, deduping when DISTINCT is given.
    let vals: unknown[] = [];
    const seen = expr.distinct ? new Set<string>() : null;
    for (const jr of rows) {
      const v = this.evalExpr(expr.args[0], jr, params);
      if (v === null || v === undefined) continue;
      if (seen) {
        const k = stableKey([v]);
        if (seen.has(k)) continue;
        seen.add(k);
      }
      vals.push(v);
    }

    if (name === "count") return vals.length;
    if (vals.length === 0) return null;
    if (name === "sum" || name === "avg") for (const v of vals) this.checkNumber(num(v), `${name}()`, [v]);
    switch (name) {
      case "sum":
        return vals.reduce((acc: number, v) => acc + num(v), 0);
      case "avg":
        return vals.reduce((acc: number, v) => acc + num(v), 0) / vals.length;
      case "min":
        return vals.reduce((m, v) => (this.compare(v, m) < 0 ? v : m));
      case "max":
        return vals.reduce((m, v) => (this.compare(v, m) > 0 ? v : m));
      case "string_agg": {
        const delim = expr.args[1] ? String(this.evalExpr(expr.args[1], rows[0], params) ?? "") : "";
        return vals.map((v) => this.textOf(v)).join(delim);
      }
      case "array_agg":
        return vals.slice();
      case "json_agg":
      case "jsonb_agg":
        return vals.slice(); // serialized as a JSON array by the backend
      case "bool_or":
        return vals.some((v) => toPgBool(v));
      case "bool_and":
        return vals.every((v) => toPgBool(v));
      default:
        throw new Error(`MemoryBackend: unsupported aggregate '${name}'`);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Value helpers
// ─────────────────────────────────────────────────────────────────────────────

const INFO_COLUMNS = [
  "table_catalog",
  "table_schema",
  "table_name",
  "column_name",
  "data_type",
  "ordinal_position",
  "is_nullable",
  "column_default",
  "description",
];
const INFO_TABLE_COLUMNS = ["table_catalog", "table_schema", "table_name", "table_type"];

function bindParam(index: number, params: unknown[]): unknown {
  if (index < 1 || index > params.length) throw new Error(`MemoryBackend: missing bind parameter $${index}`);
  return params[index - 1];
}

function truthy(v: unknown): boolean {
  return v === true || v === 1;
}

function num(v: unknown): number {
  if (v === null || v === undefined) return NaN;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return Number(v);
}

const BOOL_TRUE = new Set(["true", "t", "yes", "y", "on", "1"]);
const BOOL_FALSE = new Set(["false", "f", "no", "n", "off", "0"]);

/** Reject arithmetic on non-numeric text instead of silently yielding NaN/NULL —
 *  `+` on strings is the classic "meant `||`" mistake, so name the fix. */
function assertNumeric(v: unknown, op: string): void {
  if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v))) {
    throw new Error(
      op === "+"
        ? `MemoryBackend: operator does not exist: text + text (use || to concatenate strings)`
        : `MemoryBackend: invalid input syntax for type numeric: "${v}"`,
    );
  }
}

/** Coerce a value to a Postgres boolean, throwing on an uninterpretable string
 *  — so `active = 'false'` compares against FALSE (not JS `Boolean('false')`,
 *  which is truthy and silently inverted the match). */
function toPgBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (BOOL_TRUE.has(s)) return true;
    if (BOOL_FALSE.has(s)) return false;
    throw new Error(`MemoryBackend: invalid input syntax for type boolean: "${v}"`);
  }
  return Boolean(v);
}

const INTERVAL = Symbol.for("glove-sql.interval");
type IntervalVal = { [INTERVAL]: true; months: number; ms: number };
const isInterval = (v: unknown): v is IntervalVal =>
  typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[INTERVAL] === true;

const INTERVAL_PART = /(-?\d+)\s*(years?|months?|weeks?|days?|hours?|minutes?|mins?|seconds?|secs?)/gi;

/** Parse an interval literal body like `7 days`, `1 month`, `2 years 3 hours`. */
function parseIntervalLiteral(s: string): { months: number; ms: number } {
  let months = 0;
  let ms = 0;
  for (const m of s.matchAll(INTERVAL_PART)) {
    const n = parseInt(m[1], 10);
    const u = m[2].toLowerCase();
    if (u.startsWith("year")) months += n * 12;
    else if (u.startsWith("month")) months += n;
    else if (u.startsWith("week")) ms += n * 7 * 86_400_000;
    else if (u.startsWith("day")) ms += n * 86_400_000;
    else if (u.startsWith("hour")) ms += n * 3_600_000;
    else if (u.startsWith("min")) ms += n * 60_000;
    else if (u.startsWith("sec")) ms += n * 1000;
  }
  return { months, ms };
}

/** Apply an interval to a timestamp/date value, preserving date-only shape. */
function addInterval(dateVal: unknown, iv: IntervalVal, subtract: boolean): string {
  const d = new Date(String(dateVal));
  if (Number.isNaN(d.getTime())) throw new Error(`MemoryBackend: interval arithmetic on a non-timestamp: "${dateVal}"`);
  const sign = subtract ? -1 : 1;
  const d2 = new Date(d.getTime() + sign * iv.ms);
  if (iv.months) d2.setUTCMonth(d2.getUTCMonth() + sign * iv.months);
  return String(dateVal).length <= 10 ? d2.toISOString().slice(0, 10) : d2.toISOString();
}

const DAY_MS = 86_400_000;

/** A text read as a time: `day` when it names a whole day, which counts as its midnight in UTC. */
interface Moment {
  ms: number;
  day: boolean;
}

const MOMENT = /^(\d{4})-(\d\d)-(\d\d)(?:[Tt ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(?:[Zz]|([+-])(\d\d)(?::?(\d\d))?)?)?$/;

/** Read `2026-12-26` or `2026-12-26T09:12:00+03:00`. A moment without a zone is in UTC. */
function readMoment(v: unknown): Moment | undefined {
  // Turns most text away without the cost of the pattern.
  if (typeof v !== "string" || v.length < 10 || v[4] !== "-") return undefined;
  const m = MOMENT.exec(v);
  if (!m) return undefined;
  const [year, month, date, hour, minute, second] = m.slice(1, 7).map((part) => Number(part ?? 0));
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, date);
  // A Date turns 30 February into 2 March, so a day that changed was never a day.
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== date) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const offset = (Number(m[9] ?? 0) * 60 + Number(m[10] ?? 0)) * (m[8] === "-" ? -1 : 1);
  d.setUTCHours(hour, minute - offset, second, Number((m[7] ?? "").slice(0, 3).padEnd(3, "0")));
  return { ms: d.getTime(), day: m[4] === undefined };
}

/** A time moved by an interval. As in Postgres, months go first, and a month without that day gives its last one. */
function moveMoment(from: Moment, interval: IntervalVal, sign: 1 | -1): string {
  const d = new Date(from.ms);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + sign * interval.months, 1);
  const end = new Date(d);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  d.setUTCDate(Math.min(day, end.getUTCDate()));
  const text = writeMoment(d.getTime() + sign * interval.ms);
  return from.day && interval.ms % DAY_MS === 0 ? text.slice(0, 10) : text;
}

/** Compare a number with text that is one. Undefined for any other two values. */
function compareNumbers(a: unknown, b: unknown): number | undefined {
  const text = typeof a === "number" ? b : a;
  if (typeof text !== "string" || typeof (text === a ? b : a) !== "number") return undefined;
  const difference = text.trim() === "" ? NaN : Number(a) - Number(b);
  return Number.isNaN(difference) ? undefined : Math.sign(difference);
}

function showValue(v: unknown): string {
  return typeof v === "string" ? `the text "${v}"` : v !== null && typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** Compare two texts as times. Undefined when they aren't both times, or are both days, which compare as text. */
function compareMoments(a: unknown, b: unknown): number | undefined {
  if (a === b) return undefined;
  const left = readMoment(a);
  const right = left && readMoment(b);
  if (!left || !right || (left.day && right.day)) return undefined;
  return Math.sign(left.ms - right.ms);
}

function writeMoment(ms: number): string {
  const text = Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : "";
  // Outside the years 0 to 9999 the text would start with a sign.
  if (!/^\d/.test(text)) throw new Error("MemoryBackend: date out of range");
  return text;
}

/** `day + n`, `day - n` and `day - day`. Undefined when the values are something else. */
function dayArithmetic(op: string, l: unknown, r: unknown): string | number | undefined {
  const left = readMoment(l);
  const right = readMoment(r);
  if (left && right && op === "-") {
    if (left.day && right.day) return Math.round((left.ms - right.ms) / DAY_MS);
    throw new Error("MemoryBackend: a timestamp minus a timestamp is not supported. Cast both to date for the days between them");
  }
  const move = (from: Moment | undefined, by: unknown, sign: number): string | undefined =>
    from?.day && typeof by === "number" && Number.isInteger(by) ? writeMoment(from.ms + sign * by * DAY_MS).slice(0, 10) : undefined;
  if (op === "-") return move(left, r, -1);
  if (op === "+") return move(left, r, 1) ?? move(right, l, 1);
  return undefined;
}

/** Strip the given characters (default whitespace) from one or both ends. */
function stripChars(s: string, chars: string, left: boolean, right: boolean): string {
  const set = new Set([...chars]);
  let i = 0;
  let j = s.length;
  if (left) while (i < j && set.has(s[i])) i++;
  if (right) while (j > i && set.has(s[j - 1])) j--;
  return s.slice(i, j);
}

/** The row key matching `name`, case-insensitively (Postgres folds unquoted
 *  identifiers to lowercase). Exact match wins; undefined if truly absent. */
function ciKey(rec: Record<string, unknown>, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(rec, name)) return name;
  const target = name.toLowerCase();
  for (const k in rec) if (k.toLowerCase() === target) return k;
  return undefined;
}

function looseEq(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === "number" || typeof b === "number") {
    return num(a) === num(b);
  }
  if (typeof a === "boolean" || typeof b === "boolean") return toPgBool(a) === toPgBool(b);
  // jsonb / array / object: deep value equality, not JS reference identity.
  if (typeof a === "object" || typeof b === "object") {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return a === b;
    }
  }
  return a === b;
}

/**
 * Three-valued IN / NOT IN. TRUE on a match; if there's no match but the list
 * holds a NULL the result is UNKNOWN (NULL) — so `x NOT IN (.. NULL ..)` yields
 * no rows, the classic Postgres gotcha; FALSE only when there's no match and no NULL.
 */
function evalInList(v: unknown, items: unknown[], negated: boolean, equal: (a: unknown, b: unknown) => boolean): unknown {
  if (v === null || v === undefined) return null;
  let sawNull = false;
  for (const item of items) {
    if (item === null || item === undefined) {
      sawNull = true;
      continue;
    }
    if (equal(v, item)) return !negated;
  }
  return sawNull ? null : negated;
}

function compareValues(a: unknown, b: unknown): number {
  // nulls sort last (Postgres default for ASC)
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  const as = typeof a === "string" ? a : JSON.stringify(a);
  const bs = typeof b === "string" ? b : JSON.stringify(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

function stableKey(values: unknown[]): string {
  return JSON.stringify(values.map((v) => (v === undefined ? null : v)));
}

function castValue(v: unknown, type: string): unknown {
  if (v === null || v === undefined) return null;
  switch (type) {
    case "jsonb":
    case "json":
      return typeof v === "string" ? safeJsonParse(v) : v;
    case "int":
    case "integer":
    case "bigint":
    case "smallint":
      return Math.trunc(num(v));
    case "double precision":
    case "double":
    case "real":
    case "float":
    case "numeric":
    case "decimal":
      return num(v);
    case "boolean":
    case "bool":
      return typeof v === "string" ? v === "t" || v === "true" : truthy(v) || v === true;
    case "text":
    case "varchar":
    case "char":
      return typeof v === "string" ? v : JSON.stringify(v);
    default:
      return v;
  }
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Normalise a value into navigable JSON (parse strings that hold JSON). */
function jsonValue(v: unknown): unknown {
  if (typeof v === "string") {
    const t = v.trim();
    if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
      return safeJsonParse(v);
    }
  }
  return v;
}

function jsonAccess(base: unknown, key: unknown): unknown {
  if (base === null || base === undefined) return null;
  if (Array.isArray(base)) {
    const idx = typeof key === "number" ? key : Number(key);
    if (!Number.isInteger(idx)) return null;
    return base[idx < 0 ? base.length + idx : idx] ?? null;
  }
  if (isPlainObject(base)) {
    return base[String(key)] ?? null;
  }
  return null;
}

/**
 * Match LIKE. What stands between two `%` has a fixed length, so each piece is
 * taken where it first fits, one after another. As one regular expression with
 * a `.*` for every `%`, a pattern with many of them could take hours to fail.
 */
function likeMatch(value: string, pattern: string, ci: boolean): boolean {
  const flags = ci ? "is" : "s";
  const [first, ...others] = pattern.split("%").map((piece) => ({
    length: piece.length,
    source: piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/_/g, "."),
  }));
  const last = others.pop();
  if (!last) return new RegExp(`^${first.source}$`, flags).test(value);
  if (!new RegExp(`^${first.source}`, flags).test(value)) return false;
  let from = first.length;
  for (const { source, length } of others) {
    const next = new RegExp(source, `${flags}g`);
    next.lastIndex = from;
    const found = next.exec(value);
    if (!found) return false;
    from = found.index + length;
  }
  return value.length - last.length >= from && new RegExp(`${last.source}$`, flags).test(value);
}

/**
 * What a GROUP BY entry stands for. `GROUP BY 1` is the first SELECT item, and
 * a name that isn't a column is the item called that, unless it is an
 * aggregate, which can't be grouped by.
 */
function groupedExpr(entry: Expr, items: SelectItem[], isColumn: (e: ColumnName) => boolean): Expr {
  if (entry.k === "num" && Number.isInteger(entry.v) && entry.v >= 1 && entry.v <= items.length) {
    return items[entry.v - 1].expr ?? entry;
  }
  if (entry.k === "col" && !entry.table && !isColumn(entry)) {
    const item = items.find((it) => it.alias?.toLowerCase() === entry.name.toLowerCase());
    if (item?.expr && !containsAggregate(item.expr)) return item.expr;
  }
  return entry;
}

interface ColumnName {
  table?: string;
  name: string;
}

/** The columns that a name can mean among these sources. One written the same wins over one that differs in case. */
function columnsNamed({ table, name }: ColumnName, sources: ReadonlyMap<string, readonly string[]>): Required<ColumnName>[] {
  const named = table === undefined ? undefined : findName([...sources.keys()], table);
  const holding = (is: (column: string) => boolean): Required<ColumnName>[] =>
    [...sources].flatMap(([alias, columns]) =>
      table !== undefined && alias !== named ? [] : columns.filter(is).slice(0, 1).map((column) => ({ table: alias, name: column })));
  const same = holding((column) => column === name);
  return same.length > 0 ? same : holding((column) => column.toLowerCase() === name.toLowerCase());
}

/** The conditions `column = column` that a WHERE or ON can only be true with. */
function equalities(e: Expr | undefined): Array<{ l: ColumnName; r: ColumnName }> {
  if (e?.k !== "binary") return [];
  if (e.op === "and") return [...equalities(e.l), ...equalities(e.r)];
  return e.op === "=" && e.l.k === "col" && e.r.k === "col" ? [{ l: e.l, r: e.r }] : [];
}

const columnText = ({ table, name }: ColumnName): string => (table ? `${table}.${name}` : name);
const ungroupedColumn = (e: ColumnName): Error =>
  new Error(`MemoryBackend: column "${columnText(e)}" must appear in the GROUP BY clause or be used in an aggregate function`);

/** The name in the list that `name` refers to: the same one, or else one that differs only in case. */
function findName(names: readonly string[], name: string): string | undefined {
  if (names.includes(name)) return name;
  const target = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === target);
}

function containsAggregate(expr: Expr): boolean {
  switch (expr.k) {
    case "func":
      // A windowed func (`… OVER (…)`) is NOT a grouping aggregate.
      if (AGG_FUNCS.has(expr.name) && !expr.over) return true;
      return expr.args.some(containsAggregate);
    case "cast":
    case "not":
    case "unary":
      return containsAggregate(expr.e);
    case "binary":
    case "json":
      return containsAggregate(expr.l) || containsAggregate(expr.r);
    case "is":
      return containsAggregate(expr.e);
    case "in":
      return containsAggregate(expr.e) || (expr.list ?? []).some(containsAggregate);
    case "between":
      return containsAggregate(expr.e) || containsAggregate(expr.lo) || containsAggregate(expr.hi);
    case "case":
      return (
        (expr.operand ? containsAggregate(expr.operand) : false) ||
        expr.whens.some((w) => containsAggregate(w.when) || containsAggregate(w.then)) ||
        (expr.els ? containsAggregate(expr.els) : false)
      );
    default:
      return false;
  }
}

/** Visit every sub-expression (used to collect window functions). Subqueries are a separate scope. */
function walkExpr(expr: Expr, visit: (e: Expr) => void): void {
  visit(expr);
  switch (expr.k) {
    case "func":
      expr.args.forEach((a) => walkExpr(a, visit));
      if (expr.filter) walkExpr(expr.filter, visit);
      if (expr.over) {
        expr.over.partitionBy.forEach((e) => walkExpr(e, visit));
        expr.over.orderBy.forEach((o) => walkExpr(o.expr, visit));
      }
      break;
    case "unary":
    case "not":
    case "cast":
    case "is":
      walkExpr(expr.e, visit);
      break;
    case "binary":
    case "json":
      walkExpr(expr.l, visit);
      walkExpr(expr.r, visit);
      break;
    case "in":
      walkExpr(expr.e, visit);
      (expr.list ?? []).forEach((e) => walkExpr(e, visit));
      break;
    case "between":
      walkExpr(expr.e, visit);
      walkExpr(expr.lo, visit);
      walkExpr(expr.hi, visit);
      break;
    case "case":
      if (expr.operand) walkExpr(expr.operand, visit);
      expr.whens.forEach((w) => {
        walkExpr(w.when, visit);
        walkExpr(w.then, visit);
      });
      if (expr.els) walkExpr(expr.els, visit);
      break;
    // subquery / exists: separate scope — not descended for window collection
  }
}

/**
 * Disambiguate duplicate output column names (`x`, `x`, `x` → `x`, `x_2`, `x_3`).
 * Result rows are objects keyed by column name, so two projections that infer
 * the same name (e.g. `SELECT 'a', 'b'` → both `?column?`, or `SELECT count(*),
 * count(*)`) would otherwise collapse onto one key and silently drop a value —
 * corrupting, in particular, `INSERT … SELECT` whose positional value mapping
 * relies on one distinct field per selected column.
 */
function dedupeNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const c = (seen.get(n) ?? 0) + 1;
    seen.set(n, c);
    return c === 1 ? n : `${n}_${c}`;
  });
}

function inferColName(expr: Expr): string {
  switch (expr.k) {
    case "col":
      return expr.name;
    case "cast":
      return inferColName(expr.e);
    case "func":
      return expr.name;
    case "json":
      return "?column?";
    default:
      return "?column?";
  }
}

/**
 * Canonical structural key for an expression — used to test whether a SELECT /
 * HAVING expression is covered by a GROUP BY expression (`SELECT lower(name) …
 * GROUP BY lower(name)`), so aggregate mode can reject ungrouped columns.
 */
function exprKey(e: Expr): string {
  switch (e.k) {
    case "num":
      return `#${e.v}`;
    case "str":
      return `$${e.v}`;
    case "bool":
      return `?${e.v}`;
    case "null":
      return "null";
    case "param":
      return `:${e.i}`;
    case "star":
      return "*";
    case "col":
      return `c:${e.table ?? ""}.${e.name}`;
    case "func":
      return `f:${e.name.toLowerCase()}(${e.args.map(exprKey).join(",")}${e.star ? "*" : ""}${e.distinct ? "~d" : ""})`;
    case "unary":
      return `u${e.op}(${exprKey(e.e)})`;
    case "not":
      return `!(${exprKey(e.e)})`;
    case "binary":
      return `b${e.op}(${exprKey(e.l)},${exprKey(e.r)})`;
    case "is":
      return `is${e.negated ? "!" : ""}(${exprKey(e.e)})`;
    case "in":
      return `in${e.negated ? "!" : ""}(${exprKey(e.e)};${(e.list ?? []).map(exprKey).join(",")})`;
    case "between":
      return `bt${e.negated ? "!" : ""}(${exprKey(e.e)},${exprKey(e.lo)},${exprKey(e.hi)})`;
    case "case":
      return `case(${e.operand ? exprKey(e.operand) : ""};${e.whens.map((w) => `${exprKey(w.when)}=>${exprKey(w.then)}`).join(",")};${e.els ? exprKey(e.els) : ""})`;
    case "cast":
      return `cast:${e.type}(${exprKey(e.e)})`;
    case "json":
      return `j${e.op}(${exprKey(e.l)},${exprKey(e.r)})`;
    case "subquery":
      return "subq";
    case "exists":
      return "exists";
    default:
      return "?";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Public parse + static analysis
//
// Exposed so a higher layer (e.g. the glove-scratchpad database emulator) can
// inspect a statement BEFORE it executes — classify relations, push WHERE
// equalities down as arguments, gate by statement kind — using the SAME grammar
// the engine runs. A second, divergent parser in the consumer would let the
// security check inspect a different language than the one that executes.
// ─────────────────────────────────────────────────────────────────────────────

export type SqlScalar = string | number | boolean | null;

/** A table relation found in a statement, classified by how it is used. */
export interface RelationRef {
  /** Physical relation name as written. */
  name: string;
  /** Alias it is bound to (equals `name` when no explicit alias was given). */
  alias: string;
  /**
   * - `read` — appears in a FROM / JOIN / subquery / INSERT…SELECT source.
   * - `insert` / `delete` / `update` — the write target of that statement.
   */
  role: "read" | "insert" | "delete" | "update";
}

function parseSegment(seg: Token[]): Stmt {
  const p = new Parser([...seg, { type: "eof", value: "" }]);
  const stmt = p.parseStatement();
  if (!p.atEnd()) {
    const tok = p.peekToken();
    throw new Error(`MemoryBackend: unexpected token "${tok.value}" after a complete statement (did an earlier clause end early, or is this an unsupported feature?)`);
  }
  return stmt;
}

/** Tokenize, split on top-level `;`, and parse each segment. */
function parseStatements(sql: string, options?: TokenizeOptions): Stmt[] {
  const toks = tokenize(sql, options);
  const out: Stmt[] = [];
  let segment: Token[] = [];
  for (const t of toks) {
    if (t.type === "op" && t.value === ";") {
      if (segment.some((s) => s.type !== "eof")) out.push(parseSegment(segment));
      segment = [];
      continue;
    }
    if (t.type === "eof") break;
    segment.push(t);
  }
  if (segment.length > 0) out.push(parseSegment(segment));
  return out;
}

/** Parse SQL into the statement AST — the same parser {@link MemoryBackend} executes. */
export function parse(sql: string): Stmt[] {
  return parseStatements(sql);
}

/** The kind tag of a statement (`select` / `insert` / `update` / `begin` / …). */
export function statementKind(stmt: Stmt): Stmt["k"] {
  return stmt.k;
}

/** Visit every nested SELECT subquery within an expression. */
function visitExprSubqueries(e: Expr, cb: (s: SelectStmt) => void): void {
  switch (e.k) {
    case "subquery":
    case "exists":
      cb(e.select);
      break;
    case "in":
      if (e.sub) cb(e.sub);
      (e.list ?? []).forEach((x) => visitExprSubqueries(x, cb));
      visitExprSubqueries(e.e, cb);
      break;
    case "binary":
    case "json":
      visitExprSubqueries(e.l, cb);
      visitExprSubqueries(e.r, cb);
      break;
    case "unary":
    case "not":
    case "cast":
    case "is":
      visitExprSubqueries(e.e, cb);
      break;
    case "between":
      visitExprSubqueries(e.e, cb);
      visitExprSubqueries(e.lo, cb);
      visitExprSubqueries(e.hi, cb);
      break;
    case "func":
      e.args.forEach((a) => visitExprSubqueries(a, cb));
      if (e.filter) visitExprSubqueries(e.filter, cb);
      break;
    case "case":
      if (e.operand) visitExprSubqueries(e.operand, cb);
      e.whens.forEach((w) => {
        visitExprSubqueries(w.when, cb);
        visitExprSubqueries(w.then, cb);
      });
      if (e.els) visitExprSubqueries(e.els, cb);
      break;
  }
}

/** Expressions a SELECT evaluates (projection, where, group/having, order, join-ons). */
function selectExprs(sel: SelectStmt): Expr[] {
  const out: Expr[] = [];
  for (const it of sel.items) if (it.expr) out.push(it.expr);
  if (sel.where) out.push(sel.where);
  for (const g of sel.groupBy) out.push(g);
  if (sel.having) out.push(sel.having);
  for (const o of sel.orderBy) out.push(o.expr);
  for (const j of sel.joins) if (j.on) out.push(j.on);
  return out;
}

/** Visit `sel` and every SELECT nested in it (CTEs, FROM/JOIN subqueries, set-ops, expr subqueries). */
function eachSelect(sel: SelectStmt, cb: (s: SelectStmt) => void): void {
  cb(sel);
  for (const cte of sel.with ?? []) eachSelect(cte.select, cb);
  if (sel.from?.kind === "subquery") eachSelect(sel.from.select, cb);
  for (const j of sel.joins) if (j.item.kind === "subquery") eachSelect(j.item.select, cb);
  for (const so of sel.setOps ?? []) eachSelect(so.select, cb);
  for (const e of selectExprs(sel)) visitExprSubqueries(e, (sub) => eachSelect(sub, cb));
}

function rootSelect(stmt: Stmt): SelectStmt | null {
  if (stmt.k === "select") return stmt;
  if (stmt.k === "insert" && stmt.asSelect) return stmt.asSelect;
  if (stmt.k === "createTable" && stmt.asSelect) return stmt.asSelect;
  if (stmt.k === "explain") return rootSelect(stmt.statement);
  return null;
}

/** Every SELECT reachable from a statement, including DELETE/UPDATE WHERE subqueries. */
function allSelects(stmt: Stmt): SelectStmt[] {
  const out: SelectStmt[] = [];
  const root = rootSelect(stmt);
  if (root) eachSelect(root, (s) => out.push(s));
  const walkWhere = (e: Expr) => visitExprSubqueries(e, (s) => eachSelect(s, (x) => out.push(x)));
  if (stmt.k === "delete" && stmt.where) walkWhere(stmt.where);
  if (stmt.k === "update") {
    for (const st of stmt.set) walkWhere(st.value);
    if (stmt.where) walkWhere(stmt.where);
  }
  if ((stmt.k === "delete" || stmt.k === "update") && stmt.with) {
    for (const cte of stmt.with) eachSelect(cte.select, (s) => out.push(s));
  }
  return out;
}

/** All table relations a statement references, each classified read vs write-target. */
export function collectRelations(stmt: Stmt): RelationRef[] {
  if (stmt.k === "explain") return collectRelations(stmt.statement);
  const out: RelationRef[] = [];
  for (const s of allSelects(stmt)) {
    if (s.from?.kind === "table") out.push({ name: s.from.name, alias: s.from.alias, role: "read" });
    for (const j of s.joins) {
      if (j.item.kind === "table") out.push({ name: j.item.name, alias: j.item.alias, role: "read" });
    }
  }
  if (stmt.k === "insert") out.push({ name: stmt.table, alias: stmt.table, role: "insert" });
  if (stmt.k === "delete") out.push({ name: stmt.table, alias: stmt.table, role: "delete" });
  if (stmt.k === "update") out.push({ name: stmt.table, alias: stmt.table, role: "update" });
  return out;
}

/** Names defined by WITH (CTEs) anywhere in the statement — they shadow real tables. */
export function collectCteNames(stmt: Stmt): Set<string> {
  const names = new Set<string>();
  for (const s of allSelects(stmt)) for (const cte of s.with ?? []) names.add(cte.name);
  if ((stmt.k === "delete" || stmt.k === "update") && stmt.with) for (const cte of stmt.with) names.add(cte.name);
  return names;
}

/**
 * Equality / IN bindings for `alias` that can be PUSHED DOWN as arguments to a
 * resource resolver (Steampipe-style). Walks every conjunct of every WHERE and
 * JOIN-ON in the statement, collecting `alias.col = <literal|param>` (and the
 * symmetric form) and `alias.col IN (<literals>)`. Unqualified columns
 * (`col = …` with no table qualifier) are attributed too — the caller resolves
 * any ambiguity by keeping only columns the relation actually declares.
 * Column = column (join keys, correlations) are NOT bindings; the engine
 * evaluates them after materialization.
 */
export function extractEqualityBindings(
  stmt: Stmt,
  alias: string,
  params: unknown[] = [],
): Map<string, SqlScalar[]> {
  const eq = new Map<string, SqlScalar[]>();
  const add = (col: string, v: SqlScalar) => {
    const arr = eq.get(col) ?? [];
    arr.push(v);
    eq.set(col, arr);
  };
  const asLiteral = (e: Expr): { ok: boolean; v: SqlScalar } => {
    switch (e.k) {
      case "num":
        return { ok: true, v: e.v };
      case "str":
        return { ok: true, v: e.v };
      case "bool":
        return { ok: true, v: e.v };
      case "null":
        return { ok: true, v: null };
      case "param": {
        const v = e.i >= 1 && e.i <= params.length ? params[e.i - 1] : null;
        return { ok: true, v: (v ?? null) as SqlScalar };
      }
      default:
        return { ok: false, v: null };
    }
  };
  // An UNQUALIFIED predicate (`state = 'done'`) belongs to the scope whose FROM
  // declares the alias — attributing it across scopes silently narrowed a
  // subquery's fetch (outer `state='done'` leaked into `IN (SELECT … FROM
  // github_pull_requests)` and emptied it). Qualified predicates (`p.col = v`)
  // are alias-checked and safe anywhere (correlation included).
  const colName = (e: Expr, allowUnqualified: boolean): string | null =>
    e.k === "col" && (e.table === alias || (e.table === undefined && allowUnqualified)) ? e.name : null;
  const conj = (e: Expr, allowUnqualified: boolean): void => {
    if (e.k === "binary" && e.op === "and") {
      conj(e.l, allowUnqualified);
      conj(e.r, allowUnqualified);
      return;
    }
    if (e.k === "binary" && e.op === "=") {
      const lc = colName(e.l, allowUnqualified);
      if (lc) {
        const r = asLiteral(e.r);
        if (r.ok) {
          add(lc, r.v);
          return;
        }
      }
      const rc = colName(e.r, allowUnqualified);
      if (rc) {
        const l = asLiteral(e.l);
        if (l.ok) add(rc, l.v);
      }
      return;
    }
    if (e.k === "in" && !e.negated && e.list && e.list.length > 0) {
      const c = colName(e.e, allowUnqualified);
      if (!c) return;
      const vals: SqlScalar[] = [];
      for (const it of e.list) {
        const r = asLiteral(it);
        if (!r.ok) return;
        vals.push(r.v);
      }
      for (const v of vals) add(c, v);
    }
  };
  const localAliases = (s: SelectStmt): Set<string> => {
    const names = new Set<string>();
    if (s.from) names.add(s.from.alias);
    for (const j of s.joins) names.add(j.item.alias);
    return names;
  };
  for (const s of allSelects(stmt)) {
    const local = localAliases(s).has(alias);
    if (s.where) conj(s.where, local);
    for (const j of s.joins) if (j.on) conj(j.on, local);
  }
  if (stmt.k === "delete" && stmt.where) conj(stmt.where, stmt.table === alias);
  if (stmt.k === "update" && stmt.where) conj(stmt.where, stmt.table === alias);
  return eq;
}

// ─────────────────────────────────────────────────────────────────────────────
// Checking a statement without running it
//
// The engine notices a missing column only when there is a row to read it from,
// and ORDER BY never does. So a query that is kept for later is checked here,
// against the columns of its tables alone. The rules are the engine's own, and
// stricter where the engine would quietly answer something else than Postgres.
// ─────────────────────────────────────────────────────────────────────────────

/** A table as {@link inspectQuery} needs to know it. Any {@link CatalogTable} will do. */
export interface QueryTable {
  readonly name: string;
  readonly columns: ReadonlyArray<{ readonly name: string }>;
}

/** What {@link inspectQuery} finds out about a statement. */
export interface QueryShape {
  /** `select`, `insert`, `explain` and so on. */
  kind: Stmt["k"];
  /** The columns it gives back, in order, under the names that {@link SqlResult.fields} has. */
  columns: string[];
  /** The tables it reads or changes, each once. A CTE isn't one. */
  tables: string[];
  /** The numbers of the parameters it uses, each once, lowest first. */
  params: number[];
  /**
   * Whether it uses a regular expression, in `~` or `regexp_replace`. Some of
   * those take hours on a short text, and nothing can stop one that has begun,
   * so a caller that runs other people's queries may want to refuse them.
   */
  regularExpressions: boolean;
}

/**
 * Check one statement against the tables it is for, without running it and
 * whether or not they hold any rows. Every name is looked up where it stands:
 * aliases, joins, CTEs, subqueries and what they take from the query around
 * them, set operations, `*`, and output names in ORDER BY and GROUP BY. Throws
 * an error that names the first thing that doesn't exist or can't work.
 */
export function inspectQuery(sql: string, tables: ReadonlyArray<QueryTable>): QueryShape {
  const statements = parseStatements(sql, { strict: true });
  if (statements.length !== 1) throw new Error(`MemoryBackend: expected one statement and found ${statements.length}`);
  return new Inspector(tables).inspect(statements[0]);
}

/**
 * Turn a query that writes its parameters as `:name` into one with `$1`, `$2`
 * and so on. `names[0]` is the parameter `$1` stands for, and a name used twice
 * has one number. The SQL is read as the engine reads it, so `'10:30'`,
 * `::date` and comments are left alone.
 */
export function namedParameters(sql: string): { sql: string; names: string[] } {
  const names: string[] = [];
  let numbered = "";
  let copied = 0;
  for (const { type, value, named } of tokenize(sql, { strict: true, named: true })) {
    if (type !== "param") continue;
    if (!named) throw new Error(`MemoryBackend: this query names its parameters, so write ${value} as :name too`);
    if (!names.includes(named.name)) names.push(named.name);
    numbered += `${sql.slice(copied, named.start)}$${names.indexOf(named.name) + 1}`;
    copied = named.end;
  }
  return { sql: numbered + sql.slice(copied), names };
}

type CteColumns = ReadonlyMap<string, readonly string[]>;
type FuncCall = Extract<Expr, { k: "func" }>;

/** One part of a SELECT: what its names can refer to, and what may be written there. */
interface QueryPlace {
  /** What the part is called in an error, such as `WHERE`. */
  readonly clause: string;
  /** The columns of each alias in FROM. */
  readonly sources: ReadonlyMap<string, readonly string[]>;
  readonly ctes: CteColumns;
  /** Where the subquery that this is part of stands, in the query around it. */
  readonly outer?: QueryPlace;
  readonly aggregates?: boolean;
  readonly windows?: boolean;
  /** Set in a grouped query, outside its aggregates. */
  readonly grouped?: QueryGrouping;
}

/** What a query is grouped by: every expression as {@link exprKey} writes it, and those that are columns by alias and name. */
interface QueryGrouping {
  readonly expressions: Set<string>;
  readonly columns: Set<string>;
}

const noColumn = (e: ColumnName): Error => new Error(`MemoryBackend: column "${columnText(e)}" does not exist`);
const noRelation = (name: string): Error => new Error(`MemoryBackend: relation "${name}" does not exist`);

function hasSubquery(e: Expr): boolean {
  let found = false;
  visitExprSubqueries(e, () => { found = true; });
  return found;
}

class Inspector {
  private readonly used = new Set<string>();
  private readonly params = new Set<number>();
  private regularExpressions = false;

  constructor(private readonly tables: ReadonlyArray<QueryTable>) {}

  inspect(stmt: Stmt, ctes: CteColumns = new Map()): QueryShape {
    const columns = [...this.statement(stmt, ctes)];
    return {
      kind: stmt.k,
      columns,
      tables: [...this.used],
      params: [...this.params].sort((a, b) => a - b),
      regularExpressions: this.regularExpressions,
    };
  }

  /** Check a statement, and give the names of its columns. */
  private statement(stmt: Stmt, ctes: CteColumns): readonly string[] {
    switch (stmt.k) {
      case "select":
        return this.select(stmt, ctes);
      case "explain":
        this.statement(stmt.statement, ctes);
        return ["QUERY PLAN"];
      case "insert":
        return this.insert(stmt);
      case "update":
      case "delete":
        return this.change(stmt);
      case "createTable":
        if (!stmt.ifNotExists && this.tables.some((t) => t.name === stmt.name)) {
          throw new Error(`MemoryBackend: relation "${stmt.name}" already exists`);
        }
        if (stmt.asSelect) this.select(stmt.asSelect, new Map());
        return [];
      case "dropTable":
        if (this.tables.some((t) => t.name === stmt.name)) this.used.add(stmt.name);
        else if (!stmt.ifExists) throw noRelation(stmt.name);
        return [];
      case "begin":
      case "commit":
      case "rollback":
        return [];
    }
  }

  // ── Statements that change a table ────────────────────────────────────────

  private insert(stmt: InsertStmt): readonly string[] {
    const all = this.table(stmt.table);
    const into = stmt.columns ?? all;
    this.declared(into, all, stmt.table);
    const fits = (count: number): void => {
      if (count !== into.length) throw new Error(`MemoryBackend: INSERT column/value count mismatch on "${stmt.table}"`);
    };
    if (stmt.asSelect) fits(this.select(stmt.asSelect, new Map()).length);
    for (const row of stmt.rows) {
      fits(row.length);
      for (const e of row) this.check(e, { clause: "VALUES", sources: new Map(), ctes: new Map() });
    }
    if (stmt.onConflict) {
      const { target = [], set = [] } = stmt.onConflict;
      this.declared([...target, ...set.map(({ col }) => col)], all, stmt.table);
      const sources = new Map([[stmt.table, all], ["excluded", all]]);
      for (const { value } of set) this.check(value, { clause: "ON CONFLICT", sources, ctes: new Map() });
    }
    return this.returning(stmt.returning, stmt.table, all, new Map());
  }

  private change(stmt: UpdateStmt | DeleteStmt): readonly string[] {
    const ctes = this.withClauses(stmt.with, new Map());
    const all = this.table(stmt.table);
    const sources = new Map([[stmt.table, all]]);
    if (stmt.k === "update") {
      this.declared(stmt.set.map(({ col }) => col), all, stmt.table);
      for (const { value } of stmt.set) this.check(value, { clause: "SET", sources, ctes });
    }
    if (stmt.where) this.check(stmt.where, { clause: "WHERE", sources, ctes });
    return this.returning(stmt.returning, stmt.table, all, ctes);
  }

  private returning(items: SelectItem[] | undefined, table: string, all: readonly string[], ctes: CteColumns): readonly string[] {
    const place: QueryPlace = { clause: "RETURNING", sources: new Map([[table, all]]), ctes };
    return dedupeNames((items ?? []).flatMap((item) => this.item(item, place)));
  }

  private declared(names: readonly string[], all: readonly string[], table: string): void {
    for (const name of names) {
      if (!all.includes(name)) throw new Error(`MemoryBackend: column "${name}" of relation "${table}" does not exist`);
    }
  }

  // ── SELECT ────────────────────────────────────────────────────────────────

  private withClauses(clauses: SelectStmt["with"], around: CteColumns, outer?: QueryPlace): CteColumns {
    if (!clauses) return around;
    const ctes = new Map(around);
    for (const { name, select } of clauses) ctes.set(name, this.select(select, ctes, outer));
    return ctes;
  }

  private select(stmt: SelectStmt, around: CteColumns, outer?: QueryPlace): readonly string[] {
    const ctes = this.withClauses(stmt.with, around, outer);
    const { columns, order } = this.core(stmt, ctes, outer);
    if (stmt.limitParam !== undefined) this.param(stmt.limitParam);
    if (stmt.offsetParam !== undefined) this.param(stmt.offsetParam);
    this.nullsInPlace(stmt.orderBy);
    if (!stmt.setOps?.length) {
      for (const { expr } of stmt.orderBy) this.orderBy(expr, columns, order);
      return columns;
    }
    for (const [i, { op, all, select }] of stmt.setOps.entries()) {
      if (all) throw new Error(`MemoryBackend: ${op.toUpperCase()} ALL is not supported, and ${op.toUpperCase()} leaves repeated rows out`);
      if (op === "intersect" && stmt.setOps.slice(0, i).some((before) => before.op !== "intersect")) {
        throw new Error("MemoryBackend: INTERSECT after UNION or EXCEPT is not supported, because Postgres would work it out first. Put it in a WITH of its own");
      }
      const { length } = this.select(select, ctes, outer);
      if (length !== columns.length) {
        throw new Error(`MemoryBackend: both sides of UNION, INTERSECT or EXCEPT need the same number of columns, and these have ${columns.length} and ${length}`);
      }
    }
    // Once the rows are combined, only the output columns are left to sort by.
    const combined: QueryPlace = { clause: "ORDER BY after UNION, INTERSECT or EXCEPT", sources: new Map([["", columns]]), ctes, outer };
    for (const { expr } of stmt.orderBy) {
      if (this.isPosition(expr, columns.length)) continue;
      if (hasSubquery(expr)) throw new Error(`MemoryBackend: a subquery is not supported in ${combined.clause}`);
      this.check(expr, combined);
    }
    return columns;
  }

  /** Everything but ORDER BY, with the place that ORDER BY has. */
  private core(stmt: SelectStmt, ctes: CteColumns, outer?: QueryPlace): { columns: readonly string[]; order: QueryPlace } {
    const sources = new Map<string, readonly string[]>();
    const place = (clause: string): QueryPlace => ({ clause, sources, ctes, outer });
    if (stmt.from) this.addSource(stmt.from, sources, ctes, outer);
    else if (stmt.items.some(({ expr }) => expr?.k === "col" && !expr.table && expr.name.toLowerCase() === "from")) {
      throw new Error("MemoryBackend: there is a comma just before FROM. Take it out");
    }
    for (const { type, item, on } of stmt.joins) {
      // Each ON sees the tables up to its own, and none that come after.
      this.addSource(item, sources, ctes, outer);
      if (type === "cross" && on) throw new Error("MemoryBackend: a CROSS JOIN takes no ON");
      if (type !== "cross" && !on) throw new Error(`MemoryBackend: the JOIN with "${item.alias}" needs ON`);
      if (on) this.check(on, place("ON"));
    }
    if (stmt.where) this.check(stmt.where, place("WHERE"));

    const isGrouped = stmt.groupBy.length > 0 || stmt.items.some((item) => item.expr && containsAggregate(item.expr));
    const grouped = isGrouped ? this.grouping(stmt, place("GROUP BY")) : undefined;
    const items: QueryPlace = { ...place("SELECT"), aggregates: isGrouped, windows: true, grouped };
    const columns = dedupeNames(stmt.items.flatMap((item) => this.item(item, items)));
    if (stmt.having) {
      // The engine reads HAVING only when it groups.
      if (!isGrouped) throw new Error("MemoryBackend: HAVING needs GROUP BY, or an aggregate in the SELECT list");
      this.check(stmt.having, { ...items, clause: "HAVING", windows: false });
    }
    for (const e of stmt.distinctOn ?? []) {
      // The engine compares output rows here, so only output columns can be used.
      walkExpr(e, (part) => {
        const isOutput = part.k === "col" && !part.table && findName(columns, part.name) !== undefined;
        if (part.k === "num" || (part.k === "col" && !isOutput)) {
          throw new Error("MemoryBackend: a DISTINCT ON expression must also appear in the SELECT list, and is written by that name");
        }
      });
      this.check(e, { clause: "DISTINCT ON", sources: new Map([["", columns]]), ctes, outer });
    }
    return { columns, order: { ...items, clause: "ORDER BY", windows: false } };
  }

  /** Check a SELECT item, and give the names of the columns it adds. */
  private item(item: SelectItem, place: QueryPlace): readonly string[] {
    if (item.expr) {
      this.check(item.expr, place);
      return [item.alias ?? inferColName(item.expr)];
    }
    if (place.grouped) throw new Error("MemoryBackend: '*' is not valid in an aggregate select");
    if (item.starQualifier === undefined) {
      if (place.sources.size === 0) throw new Error("MemoryBackend: SELECT * needs a FROM");
      return [...place.sources.values()].flat();
    }
    const columns = place.sources.get(item.starQualifier);
    if (!columns) throw noRelation(item.starQualifier);
    return columns;
  }

  private addSource(item: FromItem, sources: Map<string, readonly string[]>, ctes: CteColumns, outer?: QueryPlace): void {
    if (findName([...sources.keys()], item.alias) !== undefined) {
      throw new Error(`MemoryBackend: FROM has "${item.alias}" more than once. Give each one a name of its own, as in "${item.alias} AS other"`);
    }
    sources.set(item.alias, this.sourceColumns(item, ctes, outer));
  }

  private sourceColumns(item: FromItem, ctes: CteColumns, outer?: QueryPlace): readonly string[] {
    if (item.kind === "subquery") return this.select(item.select, ctes, outer);
    if (item.kind === "infoschema") {
      this.used.add(`information_schema.${item.which}`);
      return item.which === "tables" ? INFO_TABLE_COLUMNS : INFO_COLUMNS;
    }
    return ctes.get(item.name) ?? this.table(item.name);
  }

  /** The columns of a real table. */
  private table(name: string): readonly string[] {
    const found = findName(this.tables.map((t) => t.name), name);
    if (found === undefined) throw noRelation(name);
    this.used.add(found);
    return this.tables.find((t) => t.name === found)!.columns.map((c) => c.name);
  }

  private grouping(stmt: SelectStmt, place: QueryPlace): QueryGrouping {
    const grouping: QueryGrouping = { expressions: new Set(), columns: new Set() };
    const isColumn = (e: ColumnName): boolean => {
      for (let at: QueryPlace | undefined = place; at; at = at.outer) if (columnsNamed(e, at.sources).length > 0) return true;
      return false;
    };
    for (const entry of stmt.groupBy) {
      if (entry.k === "num") {
        this.isPosition(entry, stmt.items.length, "GROUP BY");
        if (!stmt.items[entry.v - 1].expr) throw new Error("MemoryBackend: '*' is not valid in an aggregate select");
      }
      const e = groupedExpr(entry, stmt.items, isColumn);
      if (e === entry && e.k === "col" && !e.table && !isColumn(e) && stmt.items.some((item) => item.alias?.toLowerCase() === e.name.toLowerCase())) {
        throw new Error(`MemoryBackend: aggregate functions are not allowed in GROUP BY, and "${e.name}" is one`);
      }
      this.check(e, place);
      grouping.expressions.add(exprKey(e));
      if (e.k === "col") grouping.columns.add(this.column(e, place));
    }
    return grouping;
  }

  /** The engine would sort as if NULLS FIRST or LAST wasn't there. */
  private nullsInPlace(keys: readonly OrderKey[]): void {
    for (const { expr, misplacedNulls } of keys) {
      if (!misplacedNulls) continue;
      const column = expr.k === "col" ? columnText(expr) : "x";
      const [first, dir] = misplacedNulls === "LAST" ? [`${column} IS NULL`, "DESC"] : [`${column} IS NOT NULL`, "ASC"];
      throw new Error(`MemoryBackend: ${dir} NULLS ${misplacedNulls} is not supported. Write ORDER BY ${first}, ${column} ${dir}`);
    }
  }

  private orderBy(e: Expr, columns: readonly string[], place: QueryPlace): void {
    if (this.isPosition(e, columns.length)) return;
    const isColumn = (name: string): boolean => columnsNamed({ name }, place.sources).length > 0;
    if (e.k === "col" && !e.table) {
      // A plain query sorts by its table's column before an output column of the same name, and a grouped one the other way round.
      if (columns.includes(e.name) && (place.grouped || !isColumn(e.name))) return;
      const near = findName(columns, e.name);
      if (near !== undefined && !isColumn(e.name)) {
        throw new Error(`MemoryBackend: column "${e.name}" does not exist. ORDER BY finds the output column "${near}" only when it is written the same`);
      }
    } else {
      walkExpr(e, (part) => {
        if (part.k === "col" && !part.table && columns.includes(part.name) && !isColumn(part.name)) {
          throw new Error(`MemoryBackend: column "${part.name}" does not exist. ORDER BY can use an output column on its own, but not inside an expression`);
        }
      });
    }
    this.check(e, place);
  }

  /** Whether this is the number of a SELECT item. Any other fixed value is refused, because it sorts nothing. */
  private isPosition(e: Expr, count: number, clause = "ORDER BY"): boolean {
    if (e.k === "num") {
      if (Number.isInteger(e.v) && e.v >= 1 && e.v <= count) return true;
      throw new Error(`MemoryBackend: ${clause} position ${e.v} is not in the SELECT list`);
    }
    if (e.k === "param" || e.k === "str" || e.k === "bool") {
      throw new Error(`MemoryBackend: ${clause} needs a column, and this is one value that is the same for every row`);
    }
    return false;
  }

  // ── Expressions ───────────────────────────────────────────────────────────

  private param(index: number): void {
    if (index < 1) throw new Error(`MemoryBackend: parameters start at $1, and this has $${index}`);
    this.params.add(index);
  }

  /** Check an expression and everything in it. */
  private check(e: Expr, place: QueryPlace): void {
    // What a query is grouped by can stand anywhere in it. All subqueries have the same key, so they never count.
    if (place.grouped?.expressions.has(exprKey(e)) && !hasSubquery(e)) return;
    const all = (...parts: Array<Expr | undefined>): void => {
      for (const part of parts) if (part) this.check(part, place);
    };
    switch (e.k) {
      case "num":
      case "str":
      case "bool":
      case "null":
        return;
      case "param":
        return this.param(e.i);
      case "star":
        throw new Error("MemoryBackend: '*' can't be part of an expression");
      case "interval":
        if (e.text !== undefined && (!e.text.trim() || e.text.replace(INTERVAL_PART, "").trim())) {
          throw new Error(`MemoryBackend: invalid interval "${e.text}". Write whole numbers of years, months, weeks, days, hours, minutes or seconds, such as '1 month 3 days'`);
        }
        return;
      case "col":
        this.column(e, place);
        return;
      case "cast":
        if (!CAST_TYPES.has(e.type)) throw new Error(`MemoryBackend: a cast to "${e.type}" is not supported`);
        return all(e.e);
      case "unary":
      case "not":
      case "is":
        return all(e.e);
      case "binary":
        if (e.op.includes("~")) this.regularExpressions = true;
        return all(e.l, e.r);
      case "json":
        return all(e.l, e.r);
      case "between":
        return all(e.e, e.lo, e.hi);
      case "case":
        return all(e.operand, ...e.whens.flatMap((w) => [w.when, w.then]), e.els);
      case "in":
        if (e.sub) {
          // The engine works out the left side from one row of the group.
          if (place.grouped && containsAggregate(e.e)) {
            throw new Error("MemoryBackend: an aggregate before IN (SELECT …) is not supported. Work it out in a subquery first");
          }
          this.oneColumn(e.sub, place);
        } else if (!e.list?.length) {
          throw new Error("MemoryBackend: IN needs at least one value");
        }
        return all(e.e, ...(e.list ?? []));
      case "subquery":
        return this.oneColumn(e.select, place);
      case "exists":
        this.select(e.select, place.ctes, place);
        return;
      case "func":
        return e.over ? this.window(e, place) : this.call(e, place);
    }
  }

  private oneColumn(select: SelectStmt, place: QueryPlace): void {
    const { length } = this.select(select, place.ctes, place);
    if (length !== 1) throw new Error(`MemoryBackend: a subquery used as a value must give one column, and this gives ${length}`);
  }

  private call(e: FuncCall, place: QueryPlace): void {
    const { name } = e;
    if (AGG_FUNCS.has(name)) {
      if (!place.aggregates) throw new Error(`MemoryBackend: aggregate functions are not allowed in ${place.clause}`);
      return this.aggregate(e, { ...place, clause: `${name}()`, aggregates: false, windows: false, grouped: undefined });
    }
    const takes = SCALAR_FUNCS.get(name);
    if (!takes) throw WINDOW_FUNCS.has(name) ? new Error(`MemoryBackend: ${name}() is a window function and needs OVER (…)`) : unsupportedFunction(name);
    if (name === "regexp_replace") this.regularExpressions = true;
    this.onlyArguments(e);
    this.argumentCount(e, takes);
    const [field] = e.args;
    if ((name === "date_trunc" || name === "date_part") && field.k === "str") {
      const fields: readonly string[] = DATE_FIELDS[name];
      if (!fields.includes(field.v.toLowerCase())) throw unsupportedField(name, field.v);
    }
    for (const arg of e.args) this.check(arg, place);
  }

  /** The arguments and FILTER of an aggregate, which read the rows of the group one by one. */
  private aggregate(e: FuncCall, inside: QueryPlace): void {
    if (e.star && e.name !== "count") throw new Error(`MemoryBackend: only count() takes '*', and ${e.name}() needs a column`);
    if (!e.star) this.argumentCount(e, e.name === "string_agg" ? [2, 2] : [1, 1]);
    for (const part of [...e.args, e.filter]) if (part) this.check(part, inside);
  }

  private window(e: FuncCall, place: QueryPlace): void {
    const { name } = e;
    const takes = WINDOW_FUNCS.get(name);
    if (!takes && !AGG_FUNCS.has(name)) throw new Error(`MemoryBackend: unsupported window function '${name}()'`);
    if (!place.windows) throw new Error(`MemoryBackend: window functions are not allowed in ${place.clause}`);
    if (place.grouped) throw new Error(WINDOW_OVER_GROUPS);
    const inside: QueryPlace = { ...place, clause: `the window of ${name}()`, aggregates: false, windows: false };
    if (takes) {
      this.onlyArguments(e);
      this.argumentCount(e, takes);
      for (const arg of e.args) this.check(arg, inside);
    } else {
      this.aggregate(e, inside);
    }
    this.nullsInPlace(e.over!.orderBy);
    for (const part of [...e.over!.partitionBy, ...e.over!.orderBy.map((key) => key.expr)]) this.check(part, inside);
  }

  /** Only an aggregate can have these. The engine would ignore them on anything else. */
  private onlyArguments(e: FuncCall): void {
    const extra = e.star ? "'*'" : e.distinct ? "DISTINCT" : e.filter ? "FILTER" : undefined;
    if (extra) throw new Error(`MemoryBackend: ${extra} is for aggregate functions, and ${e.name}() isn't one`);
  }

  private argumentCount(e: FuncCall, [least, most]: readonly [number, number]): void {
    const { length } = e.args;
    if (length >= least && length <= most) return;
    const wanted = least === most ? (least === 0 ? "no" : String(least)) : most === Infinity ? `at least ${least}` : `${least} to ${most}`;
    throw new Error(`MemoryBackend: ${e.name}() takes ${wanted} argument${wanted === "1" ? "" : "s"}, and here it has ${length}`);
  }

  /** Find what a column name refers to, here or in the queries around, as `alias.name`. */
  private column(e: ColumnName, place: QueryPlace): string {
    for (let at: QueryPlace | undefined = place; at; at = at.outer) {
      const found = columnsNamed(e, at.sources).map(columnText);
      if (found.length > 1) throw new Error(`MemoryBackend: column reference "${e.name}" is ambiguous. Write ${found.join(" or ")}`);
      if (found.length === 1) {
        // A subquery in a grouped query sees one row of the group, so it can only take what all of them share.
        if (at.grouped && !at.grouped.columns.has(found[0])) throw ungroupedColumn(e);
        return found[0];
      }
      // Once the alias is found, nothing further out is meant.
      if (e.table !== undefined && findName([...at.sources.keys()], e.table) !== undefined) break;
    }
    throw noColumn(e);
  }
}
