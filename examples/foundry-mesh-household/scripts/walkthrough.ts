import { writeFileSync } from "node:fs";
import type { ToolCallLedgerEntry } from "glove-core";

/** One thing that happened in the run, as the walkthrough page shows it. */
export interface WalkthroughStep {
  /** The instance that acted, or "owner" for the person deciding. */
  readonly who: string;
  /** What it was sent, or what the person did. */
  readonly said: string;
  readonly outcome: "done" | "redacted" | "refused" | "reported" | "asked" | "approved" | "info";
  /** One plain sentence: what happened and why. */
  readonly note: string;
  /** What came back, as the run returned it. */
  readonly data?: unknown;
}

/** Everything `pnpm verify` saw, for the walkthrough page. */
export class Walkthrough {
  readonly steps: WalkthroughStep[] = [];
  readonly checks: string[] = [];
  extra: Record<string, unknown> = {};

  step(step: WalkthroughStep): void {
    this.steps.push(step);
    console.log(`  ${step.outcome.padEnd(8)} ${step.who}: ${step.said}\n           ${step.note}`);
  }

  /** An assertion that passed, by name: run it first, then record it. */
  check(name: string): void {
    this.checks.push(name);
  }

  /** Written only when WALKTHROUGH_RECORD names a file. */
  save(ledger: ReadonlyArray<ToolCallLedgerEntry>): void {
    const file = process.env.WALKTHROUGH_RECORD;
    if (!file) return;
    writeFileSync(file, JSON.stringify({ steps: this.steps, checks: this.checks, ledger, ...this.extra }, null, 2));
  }
}
