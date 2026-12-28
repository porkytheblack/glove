// The shapes of a cache: how its tables are described, what a write says, and
// what comes back.

export type CacheFieldType = "text" | "integer" | "number" | "boolean" | "date" | "timestamp" | "json";

/** A definition as it is kept: checked, with every short form written out. */
export interface CacheDefinition {
  readonly cache: string;
  readonly version: number;
  readonly about?: string;
  readonly tables: Readonly<Record<string, CacheTable>>;
  readonly queries: Readonly<Record<string, CacheQuery>>;
}

export interface CacheTable {
  readonly about?: string;
  /** The field that tells records apart. */
  readonly key: string;
  readonly fields: Readonly<Record<string, CacheField>>;
}

/** A field is required unless it is `optional` or has a `default`. */
export interface CacheField {
  readonly type: CacheFieldType;
  readonly optional?: boolean;
  /** Used when a new record doesn't give the field. */
  readonly default?: unknown;
  /** The only values a text field may hold. */
  readonly values?: ReadonlyArray<string>;
  readonly about?: string;
}

export interface CacheQuery {
  readonly about?: string;
  /** One `SELECT`, with its arguments written as `:name`. */
  readonly sql: string;
  readonly args: Readonly<Record<string, CacheFieldType>>;
}

/** What to do with the records when the design changes. `from`, `to` and `field` are written `invoices.total`. */
export type CacheStep =
  | { readonly op: "rename"; readonly from: string; readonly to: string }
  | { readonly op: "convert"; readonly field: string; readonly to: CacheFieldType }
  | { readonly op: "drop"; readonly field: string }
  | { readonly op: "drop"; readonly table: string };

export type CacheOperation =
  | { readonly op: "insert"; readonly table: string; readonly row: Readonly<Record<string, unknown>> }
  | {
      readonly op: "update";
      readonly table: string;
      readonly id: string | number;
      readonly set: Readonly<Record<string, unknown>>;
      readonly if?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly op: "upsert";
      readonly table: string;
      readonly row: Readonly<Record<string, unknown>>;
      readonly if?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly op: "delete";
      readonly table: string;
      readonly id: string | number;
      readonly if?: Readonly<Record<string, unknown>>;
    };

/** What `write` takes. */
export interface CacheWrite {
  readonly cache: string;
  /** The same key twice is one write. */
  readonly key?: string;
  readonly write: ReadonlyArray<CacheOperation>;
}

/** One record as it is kept: every field of its table, with `null` where it has no value. */
export type CacheRecord = Readonly<Record<string, unknown>>;

/** One record that a write changed. It names the fields and never says what they hold. */
export interface CacheChange {
  readonly table: string;
  readonly op: "insert" | "update" | "delete";
  readonly id: string;
  /** For an update: the fields that hold something else now. */
  readonly fields?: ReadonlyArray<string>;
}

/** What began a change. `kind` is open: an application can have others. */
export interface CacheCause {
  readonly kind: "tap" | "event" | "schedule" | "turn" | "playbook" | "host" | (string & {});
  readonly [detail: string]: unknown;
}

/** What led to a write, carried onto its event. */
export interface CacheContext {
  readonly cause?: CacheCause;
  /** Everything that led here, oldest first. See `extendChain`. */
  readonly chain?: ReadonlyArray<string>;
}

/** Records changed. */
export interface CacheChanged {
  readonly kind: "cache.changed";
  /** The cache and its revision, such as `shop:12`. */
  readonly id: string;
  readonly cache: string;
  readonly revision: number;
  readonly changes: ReadonlyArray<CacheChange>;
  readonly cause: CacheCause;
  readonly chain: ReadonlyArray<string>;
  readonly at: string;
}

/** The design changed: rows that a screen shows may read differently now. Not an event a playbook sees. */
export interface CacheDesigned {
  readonly kind: "cache.designed";
  readonly id: string;
  readonly cache: string;
  readonly revision: number;
  readonly version: number;
  readonly at: string;
}

export type CacheEvent = CacheChanged | CacheDesigned;

/** One thing that is wrong, where it is, and what would fit. */
export interface CacheProblem {
  /** A path such as `write[1].set.status` or `tables.invoices.fields.due`. */
  readonly at: string;
  readonly problem: string;
  readonly table?: string;
  /** The key of the record, as text. */
  readonly id?: string;
  readonly field?: string;
}

export type CacheDefineReply =
  | {
      readonly ok: true;
      readonly definition: CacheDefinition;
      readonly revision: number;
      /** True when there was no such cache before. */
      readonly created: boolean;
    }
  | { readonly ok: false; readonly problems: ReadonlyArray<CacheProblem> };

/** The reply to a write that went through. */
export interface CacheWritten {
  readonly ok: true;
  readonly revision: number;
  /** Empty when every record already held what was written. */
  readonly changes: ReadonlyArray<CacheChange>;
  /** This key was used before. Nothing was written now, and the rest is the reply of that time. */
  readonly repeated?: boolean;
  /** When the key was used, on a repeated write. */
  readonly writtenAt?: string;
}

export type CacheWriteReply =
  | CacheWritten
  /** `condition`: an `if` no longer holds. `invalid`: anything else. When both happen, `invalid`. */
  | { readonly ok: false; readonly reason: "condition" | "invalid"; readonly problems: ReadonlyArray<CacheProblem> };

export type CacheQueryReply =
  | {
      readonly ok: true;
      readonly columns: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
      /** The revision of the cache that the rows were read from. */
      readonly revision: number;
      /** There were more rows than `limit`. */
      readonly truncated?: boolean;
      /** How many rows there were, when they were cut to `limit`. */
      readonly total?: number;
    }
  | { readonly ok: false; readonly problems: ReadonlyArray<CacheProblem> };

/** What there is to know about a cache without reading its records. */
export interface CacheSummary {
  readonly cache: string;
  readonly definition: CacheDefinition;
  readonly revision: number;
  /** How many records each table holds. */
  readonly records: Readonly<Record<string, number>>;
  readonly created: string;
  readonly updated: string;
}
