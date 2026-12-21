import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dataPath } from "./paths.js";

/** The household's shopping list: a JSON file standing in for a shared list app. */
const file = () => dataPath("shopping-list.json");

export function readList(): string[] {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as string[];
  } catch {
    return [];
  }
}

export function writeList(items: ReadonlyArray<string>): void {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(items, null, 2));
}

/** What is on the list when the household starts. */
export const STARTING_LIST: ReadonlyArray<string> = ["eggs", "rice", "coffee"];
