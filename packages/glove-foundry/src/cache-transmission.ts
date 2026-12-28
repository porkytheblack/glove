/**
 * What happens in a cache, as a transmission: a playbook follows changes to
 * its agent's records the way it follows mail. Foundry raises the event
 * itself, so there is no route to set up and no app to install.
 */
import { Effect, Schema } from "effect";
import type { CacheChanged } from "glove-caches";
import { InboundRoute, RouteId, TransmissionId } from "./domain.js";
import { defineTransmission, defineTransmissionEvent, defineTransmissionPredicate } from "./integration.js";

/** Which changes a playbook follows. All of them together have to hold for one record that changed. */
export interface CacheChangeFilter {
  readonly cache?: string;
  readonly table?: string;
  readonly op?: CacheChanged["changes"][number]["op"];
  /** A field that holds something else now. Only an update names its fields. */
  readonly field?: string;
}

const FILTERS: ReadonlyArray<string> = ["cache", "table", "op", "field"] satisfies ReadonlyArray<keyof CacheChangeFilter>;

/** Records changed. The event says which ones, and not what they hold. */
export const cacheChangedEvent = defineTransmissionEvent({
  id: "changed",
  direction: "inbound",
  description: "Records in one of the agent's caches changed.",
});

/** Only some changes: `parameters` is a {@link CacheChangeFilter}. */
export const cacheChangePredicate = defineTransmissionPredicate<CacheChanged>({
  id: "change",
  description: "Changes in one cache or table, of one kind, or to one field.",
  match: (event, parameters) => {
    const { cache, table, op, field } = parameters as CacheChangeFilter;
    return Effect.succeed((cache === undefined || cache === event.cache) && event.changes.some((change) =>
      (table === undefined || table === change.table) && (op === undefined || op === change.op) && (field === undefined || (change.fields?.includes(field) ?? false))));
  },
});

/** Changes to the records of the agent that has the playbook. Give it to `composePlaybook` as `transmission`. */
export const cacheTransmission = defineTransmission({
  id: "cache",
  name: "Cache",
  description: "Changes to records in the agent's own caches.",
  events: [cacheChangedEvent],
  inbound: {
    config: Schema.Struct({}),
    event: Schema.Any,
    predicates: [cacheChangePredicate],
  },
});

/** Stands in for a route. Nothing arrives by it from outside. */
export const cacheRoute = InboundRoute.make({
  id: RouteId.make("cache"),
  transmissionId: TransmissionId.make(cacheTransmission.id),
  direction: "inbound",
  visibility: "private",
  enabled: true,
  config: {},
});

/** What is wrong with the parameters of {@link cacheChangePredicate}. A misspelled one would let every change through. */
export function cacheFilterProblem(parameters: Readonly<Record<string, unknown>> = {}): string | undefined {
  for (const [name, value] of Object.entries(parameters)) {
    if (!FILTERS.includes(name)) return `There is no parameter "${name}". A change is chosen by ${FILTERS.join(", ")}.`;
    if (typeof value !== "string") return `The parameter "${name}" has to be text.`;
  }
  return undefined;
}
