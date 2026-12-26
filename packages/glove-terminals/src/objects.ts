import type { Data, DataFields } from "./document";

export function isFields(value: Data): value is DataFields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The named fields that hold something. */
export function pick<T extends object, K extends keyof T & string>(from: T, names: ReadonlyArray<K>): Pick<T, K> {
  const picked = {} as Pick<T, K>;
  for (const name of names) if (from[name] !== undefined && from[name] !== null) picked[name] = from[name];
  return picked;
}
