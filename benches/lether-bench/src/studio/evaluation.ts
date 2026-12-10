/**
 * What a studio check reports: each check separately with its evidence,
 * and one verdict that needs only the hard ones.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Grounding } from "./figures.js";

export interface CheckItem {
  id: string;
  /** Hard checks decide `acceptable`; soft ones are scored and reported beside it. */
  hard: boolean;
  /** null: could not be measured (a tool missing, nothing to measure). */
  passed: boolean | null;
  evidence: string;
  /** A soft check's score in [0, 1], when it has one. */
  score?: number | null;
}

export interface StudioEvaluation {
  schema: "lether-bench/studio-check";
  task: string;
  /** Every hard check passed. */
  acceptable: boolean;
  checks: CheckItem[];
  grounding: Record<string, Grounding>;
  /** Measurements beside the checks (pages, words, charts, requests …). */
  facts: Record<string, unknown>;
  /** Files written into the artifacts directory, relative to it. */
  images: { pages?: string[]; thumbs?: string[]; desktop?: string; mobile?: string; desktopFull?: string; mobileFull?: string; parts?: string[]; text?: string };
  /** Programs the check needed and did not find: the checks that used them are null. */
  missingTools: string[];
}

export function hardFailures(evaluation: StudioEvaluation): string[] {
  return evaluation.checks.filter((check) => check.hard && check.passed !== true).map((check) => `${check.id}: ${check.evidence}`);
}

export function finish(task: string, checks: CheckItem[], rest: Omit<StudioEvaluation, "schema" | "task" | "acceptable" | "checks">, artifacts?: string): StudioEvaluation {
  const evaluation: StudioEvaluation = { schema: "lether-bench/studio-check", task, acceptable: checks.every((check) => !check.hard || check.passed === true), checks, ...rest };
  if (artifacts) {
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(join(artifacts, "checks.json"), `${JSON.stringify(evaluation, null, 2)}\n`);
  }
  return evaluation;
}

export function pct(share: number | null | undefined): string {
  return share === null || share === undefined ? "n/a" : `${Math.round(share * 100)}%`;
}
