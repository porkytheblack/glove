// What an agent is given: three tools, and a line for each cache it has.

import type {
  GloveFoldArgs, RuntimeContextDelivery, RuntimeContextOptions, RuntimeContextProvider, ToolCallContext, ToolGroup, ToolResultData,
} from "glove-core";
import { z } from "zod";
import { createCaches, type Caches, type CachesOptions } from "./caches.js";
import { shortDefinition } from "./definition.js";
import { isObject, listed } from "./names.js";
import type { CacheContext, CacheProblem, CacheSummary } from "./types.js";
import { FIELD_TYPES } from "./values.js";

export interface CacheToolOptions extends ToolGroup {
  /**
   * What led to this call, so its writes carry it on their events: the turn,
   * and the chain that the agent's run belongs to. Without it the cause is a
   * turn and the chain is empty.
   */
  readonly context?: (call?: ToolCallContext) => CacheContext | undefined | Promise<CacheContext | undefined>;
}

export interface MountCachesOptions extends CachesOptions, CacheToolOptions {
  /** Tell the model which caches there are before each request, with one short line for each. Default true. */
  readonly prime?: boolean;
  /**
   * How those lines reach the model. Default `"request"`: read once for each
   * request. `"history"` saves them with the conversation when they change,
   * which keeps more of it the same for a model that charges less for that.
   */
  readonly delivery?: RuntimeContextDelivery;
}

/** What `mountCaches` needs of a Glove. A proxy forwards both. */
export interface CachesTarget {
  fold: <I>(tool: GloveFoldArgs<I>) => unknown;
  addContextProvider?: (provider: RuntimeContextProvider, options?: RuntimeContextOptions) => () => void;
}

/** Give an agent its caches: the three tools, and a line for each cache it has. */
export function mountCaches(glove: CachesTarget, options: MountCachesOptions): Caches {
  const { store, agent, checkDesign, keepEvents, now, prime = true, delivery = "request", context, include, filter } = options;
  const caches = createCaches({ store, agent, checkDesign, keepEvents, now });
  if (prime && !glove.addContextProvider) {
    throw new Error("mountCaches tells the model which caches there are through addContextProvider, which this Glove doesn't have. Forward it if this is a proxy, or pass prime: false.");
  }
  for (const tool of cacheTools(caches, { context, include, filter })) glove.fold(tool);
  if (prime) glove.addContextProvider!(describeCaches(caches), { delivery, key: "glove.caches" });
  return caches;
}

/** How many rows the model is shown. More would fill its context, and SQL can count and add up. */
const MOST_ROWS = 200;

const name = z.string();
const fieldType = z.enum(FIELD_TYPES as [string, ...string[]]);
const fields = z.record(name, z.union([fieldType, z.object({
  type: fieldType,
  optional: z.boolean().optional(),
  default: z.unknown().optional(),
  values: z.array(z.string()).optional().describe("The only values a text field may hold"),
  about: z.string().optional(),
})]));
const record = z.record(name, z.unknown());

const defineInput = z.object({
  cache: name.describe("The name of the cache, such as shop"),
  version: z.number().int().describe("1 for a new cache. For a change, one more than it has now"),
  about: z.string().optional().describe("What it keeps, in a few words"),
  tables: z.record(name, z.object({
    about: z.string().optional(),
    key: z.string().optional().describe("The field that tells records apart, when it isn't id"),
    fields,
  })),
  queries: z.record(name, z.object({
    about: z.string().optional(),
    args: z.record(name, fieldType).optional().describe("The type of each :name in the query"),
    sql: z.string(),
  })).optional(),
  steps: z.array(z.object({
    op: z.enum(["rename", "convert", "drop"]),
    from: z.string().optional(),
    to: z.string().optional(),
    field: z.string().optional(),
    table: z.string().optional(),
  })).optional().describe("For a change: what happens to the records that are there"),
});

const writeInput = z.object({
  cache: name,
  key: z.string().optional().describe("The same key is written once, however often it is sent"),
  write: z.array(z.object({
    op: z.enum(["insert", "update", "upsert", "delete"]),
    table: z.string(),
    id: z.union([z.string(), z.number()]).optional().describe("Which record, for update and delete"),
    row: record.optional().describe("The record, for insert and upsert"),
    set: record.optional().describe("The fields to change, for update"),
    if: record.optional().describe("What the record must still hold, for update, upsert and delete"),
  })),
});

const queryInput = z.object({
  cache: z.string().optional(),
  query: z.string().optional().describe("The name of a saved query"),
  sql: z.string().optional().describe("One SELECT of your own"),
  args: record.optional().describe("The value for each :name in the query"),
});

/** The three tools, for a host that mounts them itself. */
export function cacheTools(caches: Caches, options: CacheToolOptions = {}): Array<GloveFoldArgs<unknown>> {
  const group: ToolGroup = { include: options.include, filter: options.filter };
  const contextOf = async (call: ToolCallContext | undefined): Promise<CacheContext> => {
    const context = await options.context?.(call);
    return { ...context, cause: context?.cause ?? { kind: "turn" } };
  };
  return [{
    name: "glove_cache_define",
    description: `Make a cache, or change its design: tables that you design yourself, for records that last. They stay until you delete them, and may exist nowhere else. Use one for things there are many of and that change, such as invoices, orders or tasks.

Send the whole definition every time. A table has fields, and a key that tells its records apart: the field id, unless key names another. A field is its type, or an object when it needs more: {"type": "text", "values": ["unpaid", "paid"], "default": "unpaid"}. The types are text, integer, number, boolean, date (2026-12-26), timestamp (2026-12-26T09:12:00Z) and json. A field is required unless it is optional or has a default. Names are lower case, with _ between words.

queries are SELECTs saved with the cache, which can fill a screen when you aren't running. Write their arguments as :day, and give the type of each in args.

To change a design, send all of it with the next version. Say in steps what happens to records that are there, when something gets another name or type or goes away: {"op": "rename", "from": "invoices.total", "to": "invoices.amount"}, {"op": "convert", "field": "invoices.total", "to": "integer"}, {"op": "drop", "field": "payments.at"} or {"op": "drop", "table": "payments"}. Anything new needs no step, and a new field is optional or has a default. If one thing doesn't fit, nothing changes.`,
    jsonSchema: schemaOf(defineInput),
    access: "write",
    group,
    do: (input, _display, _glove, _signal, _selection, call) => answer(async () => {
      const reply = await caches.define(input, await contextOf(call));
      if (!reply.ok) return refuse("Nothing changed. Put these right, and send the whole definition again.", reply.problems);
      const { cache, version } = reply.definition;
      return { status: "success", data: { cache, version, created: reply.created } };
    }),
  }, {
    name: "glove_cache_write",
    description: `Add, change or delete records in a cache. Everything in write happens, in order, or none of it does.

- insert adds the record in row. It is refused when the key is there already.
- update changes the fields in set, on the record with this id.
- upsert adds the record in row, or changes those fields when it is there.
- delete removes the record with this id.

if makes a change depend on what the record holds. {"status": "unpaid"} refuses the write once the invoice is paid. Use it when you decided from something you read earlier.

Give a key when the write comes from something that could reach you twice, such as a payment, a message or an event, and name it after that thing: payment-8842. The same key is written once. Never use a key again for something new.`,
    jsonSchema: schemaOf(writeInput),
    access: "write",
    group,
    do: (input, _display, _glove, _signal, _selection, call) => answer(async () => {
      const reply = await caches.write(input, await contextOf(call));
      if (!reply.ok) {
        return refuse(reply.reason === "condition"
          ? "Nothing was written: the record has changed, and an if no longer holds. Look at the record again before you decide what to do."
          : "Nothing was written. Put these right, and send the whole write again.", reply.problems, { reason: reply.reason });
      }
      const { revision, changes, repeated, writtenAt } = reply;
      const key = isObject(input) ? input.key : undefined;
      const note = repeated
        ? `Nothing was written now. The key ${JSON.stringify(key)} was used at ${writtenAt}, and what follows is what that write did. If this is the same thing arriving again, all is well. If it is a new write, send it again with a new key.`
        : changes.length ? undefined : "Nothing changed: the records hold this already.";
      return { status: "success", data: { ...(note ? { note } : {}), ...(repeated ? { repeated } : {}), revision, changes } };
    }),
  }, {
    name: "glove_cache_query",
    description: `Look things up in your caches. With nothing given, it lists them with their tables, fields and saved queries. With only cache, it shows that one. With query it runs a saved query by its name, and with sql one SELECT of your own. Values go in args and are written :name in the query, never in quotes inside it.

This SQL works: WHERE, JOIN, GROUP BY, HAVING, ORDER BY, LIMIT, OFFSET, DISTINCT, subqueries, WITH and UNION; CASE, IN, BETWEEN, LIKE, ILIKE, coalesce, nullif, round, lower, || and concat; count, sum, avg, min, max and string_agg; row_number, rank, lag and lead with OVER; current_date, now(), date_trunc, to_char, extract, due + 7 and now() - interval '7 days', all in UTC; and data->>'city' for json. It can only read. At most ${MOST_ROWS} rows come back, so let the query count and add up.`,
    jsonSchema: schemaOf(queryInput),
    access: "read",
    group,
    do: (input) => answer(async () => {
      const asked = isObject(input) ? Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null && value !== undefined && value !== "")) : {};
      if (asked.query === undefined && asked.sql === undefined) {
        const all = await caches.list();
        const one = all.find((summary) => summary.cache === asked.cache);
        if (one) return { status: "success", data: describe(one) };
        if (asked.cache === undefined) return { status: "success", data: all.length ? { caches: all.map(describe) } : { note: "You have no caches yet. glove_cache_define makes one.", caches: [] } };
      }
      const reply = await caches.query({ ...asked, limit: MOST_ROWS } as unknown as Parameters<Caches["query"]>[0]);
      if (!reply.ok) return refuse("The query can't run. Put this right, and send it again.", reply.problems);
      const { columns, rows, truncated, total } = reply;
      return {
        status: "success",
        data: {
          ...(truncated ? { truncated, note: `These are the first ${rows.length} of ${total} rows. Narrow the query, let it count or add up, or go on with LIMIT and OFFSET.` } : {}),
          columns,
          rows,
        },
      };
    }),
  }];
}

/** The input a tool takes, for the model to read. What it sends is checked by the caches, which can say what is wrong and where. */
function schemaOf(input: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(input) as Record<string, unknown>;
}

function describe({ definition, records }: CacheSummary): Record<string, unknown> {
  return { ...shortDefinition(definition), records };
}

function refuse(message: string, problems: ReadonlyArray<CacheProblem>, more: { reason?: string } = {}): ToolResultData {
  return { status: "error", message, data: { ...more, problems } };
}

/** The store can fail, and the model has to hear that this is something else than a refusal. */
async function answer(work: () => Promise<ToolResultData>): Promise<ToolResultData> {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "error",
      message: `The place where caches are kept failed: ${message}. If this was a write, it may or may not have gone through. Look before you write again, or send it again with the key it had.`,
      data: null,
    };
  }
}

const MOST_LINES = 40;
const LONGEST_LINE = 200;

/** One line for each cache, for the model to know what it has without asking. Nothing when there are none. */
export function describeCaches(caches: Caches): RuntimeContextProvider {
  return async () => {
    try {
      const all = await caches.list();
      if (!all.length) return undefined;
      const lines = all.slice(0, MOST_LINES).map(({ cache, definition: { version, about, queries } }) => {
        const names = Object.keys(queries);
        const line = `- ${cache}, version ${version}${about ? `: ${about}` : ""}${names.length ? `${/[.!?]$/.test(about ?? "") ? "" : "."} Queries: ${listed(names)}` : ""}`.replace(/\s+/g, " ");
        return line.length > LONGEST_LINE ? `${line.slice(0, LONGEST_LINE - 1)}…` : line;
      });
      if (all.length > MOST_LINES) lines.push(`- and ${all.length - MOST_LINES} more`);
      return `Your caches, for records that last. glove_cache_query shows their design and reads them.\n${lines.join("\n")}`;
    } catch (error) {
      // A turn can do without this, and the tools say what is wrong when they are used.
      console.warn("[glove-caches] the caches couldn't be listed:", error);
      return "Your caches can't be read at the moment.";
    }
  };
}
