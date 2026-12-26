import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dataPath } from "./paths.js";

/**
 * The team's expense sheet: a JSON file standing in for your accounting
 * system. An expense does not say who filed it. Foundry keeps that, from the
 * records `add_expense` reports as created.
 */
export interface Expense {
  readonly id: string;
  readonly description: string;
  readonly amount: number;
}

const file = () => dataPath("expenses.json");

export function readExpenses(): Expense[] {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as Expense[];
  } catch {
    return [];
  }
}

export function writeExpenses(expenses: ReadonlyArray<Expense>): void {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(expenses, null, 2));
}

/** Filed before any agent existed: no instance claims this one. */
export const OPENING_SHEET: ReadonlyArray<Expense> = [
  { id: "exp_rent", description: "Office rent, January", amount: 2400 },
];
