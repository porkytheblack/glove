// What the templates share: the shapes they ask for, and reading data that may
// still be on its way.

import type { Data, DataFields } from "../document";
import { isFields } from "../objects";
import type { JsonSchema } from "../template";

export const text = (description: string): JsonSchema => ({ type: "string", description });
export const number = (description: string): JsonSchema => ({ type: "number", description });
export const flag = (description: string): JsonSchema => ({ type: "boolean", description });

export function fields(properties: Readonly<Record<string, JsonSchema>>, required: ReadonlyArray<string>, description?: string): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false, ...(description ? { description } : {}) };
}

export function listOf(items: JsonSchema, most: number, description: string): JsonSchema {
  return { type: "array", minItems: 1, maxItems: most, items, description };
}

export const TITLE = text("The question in a few words");
export const PROMPT = text("One or two sentences above it, such as what you would choose and why");
export const BUTTON = text("The words on the button that chooses");
export const CONFIRM = text("Words for a second tap, when choosing does something that can't be undone");
export const PICTURE = text("The https address of a picture");
export const FACTS: JsonSchema = {
  type: "array", maxItems: 20, items: fields({ name: text("Such as Battery"), value: text("Such as 30 hours") }, ["name", "value"]),
  description: "What you know about it. Use the same names for each, and leave out what you don't know",
};
export const SOURCE = fields({
  url: text("The https address of the page"), name: text("The name of the site"), read_at: text("When you read it, such as 2026-12-26T09:00:00Z"),
}, [], "Where you read this");

/** The entries of a list, as far as they have come. */
export function entries(value: Data): DataFields[] {
  return Array.isArray(value) ? value.filter(isFields) : [];
}

export function words(value: Data): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** The fields that hold something. */
export function known(given: DataFields): DataFields {
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
}

/** The names of the facts, in the order they first come up, so that everything is described in the same order. */
export function factNames(things: ReadonlyArray<DataFields>): string[] {
  return [...new Set(things.flatMap((thing) => entries(thing.facts).map((fact) => words(fact.name)).filter((name) => name !== undefined)))];
}

export function factOf(thing: DataFields, name: string): string | undefined {
  return words(entries(thing.facts).find((fact) => fact.name === name)?.value);
}

/** The button that chooses. */
export function choose(data: DataFields, more: DataFields): DataFields {
  return known({ id: "choose", label: words(data.button) ?? "Choose", confirm: words(data.confirm), ...more });
}
