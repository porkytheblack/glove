/**
 * Mount the database emulator onto a Glove agent: fold `execute_sql` (+
 * `explain_sql`) and prime the model to discover → invoke → act → stage.
 */
import type { IGloveRunnable, ToolGroup } from "glove-core/glove";
import type { Database } from "./database";
import { buildExecuteSqlTool, buildExplainSqlTool, type DatabaseToolOptions } from "./surface";

/**
 * Primes the agent to treat its capabilities as a relational database. The
 * cheap, obvious move becomes: walk `information_schema`, then express the answer
 * as one declarative query — composition the engine wires for it.
 */
export const DATABASE_PREAMBLE = `Your capabilities are exposed as a relational DATABASE. You have ONE tool, execute_sql, and you work entirely in SQL (Postgres dialect).

Operating discipline:
- DISCOVER before you act. The tables are listed below (each is a capability/entity). To see a table's columns: \`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'X'\`. Reference tables by their bare name (\`linear_issues\`), never schema-qualified (\`public.linear_issues\`).
- INVOKE a capability by querying its table. Push arguments through WHERE as equalities — they are inputs, not just filters: \`SELECT url FROM images WHERE prompt = 'a watercolor cat'\`. A "required key" column MUST be equated (explain_sql tells you which); other WHERE clauses filter the returned rows.
- COMPOSE in a single statement. JOIN across tables, use subqueries, or \`INSERT INTO b SELECT … FROM a\` to pipe one capability's output into another. The data flows between tools inside the query — it does NOT round-trip back to you, so prefer one declarative statement over fetch-then-fetch.
- BE DECISIVE — answer with as FEW queries as possible. Prefer ONE query that computes the result (COUNT, SUM, GROUP BY, JOIN) over many small ones. Once a query returns the data you need, STOP and give the answer. If a query errors, read the message, change only the ONE thing it names, and retry — do not re-run the same query or thrash between tables.
- ACT with INSERT / UPDATE / DELETE. A SINGLE write can be run on its own — it fires immediately and returns a confirmation. Use \`BEGIN; … COMMIT\` ONLY to stage/preview SEVERAL writes together; if you open \`BEGIN\` you must close it with \`COMMIT\` (fire) or \`ROLLBACK\` (discard) before running anything else.
- WRITES ARE IMMEDIATE and readable. A single write fires the moment you run it and its success message is authoritative, so you do NOT need to verify it. If you do re-query the table, your own writes from THIS session are already reflected (read-your-writes) — a row you INSERT shows up in a later SELECT — so verifying is safe but usually just a wasted turn. Trust the confirmation and move on.
- PREVIEW with explain_sql when unsure: it reports exactly which tables a query will hit, each one's volatility, and the arguments it resolved — without running anything.

The only data that enters your context is the rows a SELECT returns — so narrow with WHERE / LIMIT and read just what you need.`;

/** A compact "here are your tables" catalog line, primed so the model needn't
 *  spend a round-trip listing them (and can't guess a wrong table name). Columns
 *  that carry a description are surfaced too — that's where authors put the valid
 *  enum values / required-key hints (`status: unresolved | resolved | ignored`),
 *  which weak models otherwise can't see (information_schema gives only
 *  name+type) and get wrong (`'HIGH'` vs `'high'`, `!= 'resolved'`). */
function catalogHint(db: Database): string {
  const tables = db.catalog.list();
  if (tables.length === 0) return "";
  const lines = tables.map((t) => {
    const described = t.columns.filter((c) => c.description).map((c) => `${c.name} (${c.description})`);
    const detail = described.length ? `\n    columns — ${described.join("; ")}` : "";
    return `- ${t.name}: ${t.description ?? t.name}${detail}`;
  });
  return `\n\nTables available to you (use exact values as shown; run information_schema.columns for full column lists):\n${lines.join("\n")}`;
}

/** `include` / `filter` choose which of the mounted tools each model request is offered; neither, all of them. */
export interface MountDatabaseConfig extends DatabaseToolOptions, ToolGroup {
  db: Database;
  /** Prepend {@link DATABASE_PREAMBLE} to the system prompt. Default true. */
  prime?: boolean;
  /** Also fold `explain_sql`. Default true. */
  explain?: boolean;
}

/**
 * Fold the database tool(s) onto a built Glove and prime it. Returns the same
 * runnable.
 */
export function mountDatabase(glove: IGloveRunnable, config: MountDatabaseConfig): IGloveRunnable {
  const { db, prime, explain, include, filter, ...toolOpts } = config;
  const group: ToolGroup = { include, filter };
  glove.fold({ ...buildExecuteSqlTool(db, toolOpts), group });
  if (explain !== false) glove.fold({ ...buildExplainSqlTool(db, toolOpts), group });
  if (prime !== false) {
    const existing = glove.getSystemPrompt();
    const preamble = DATABASE_PREAMBLE + catalogHint(db);
    glove.setSystemPrompt(existing ? `${preamble}\n\n${existing}` : preamble);
  }
  return glove;
}
