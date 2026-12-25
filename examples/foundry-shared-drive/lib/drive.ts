import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dataPath } from "./paths.js";

/**
 * The team's drive: a JSON file standing in for Google Drive or Notion. A
 * document does not say who made it; Foundry keeps that (the application's
 * `recordOwners`) from what `create_document` reports as created.
 */
export interface DriveDocument {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** The author's working notes: shown only to whoever wrote the document. */
  readonly notes?: string;
  /** Never leaves the team's own instance, whatever a child was granted. */
  readonly confidential?: boolean;
}

const file = () => dataPath("drive.json");

export function readDrive(): DriveDocument[] {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as DriveDocument[];
  } catch {
    return [];
  }
}

export function writeDrive(documents: ReadonlyArray<DriveDocument>): void {
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(documents, null, 2));
}

/** The team's own documents, written before any agent: no instance claims these. */
export const TEAM_DRIVE: ReadonlyArray<DriveDocument> = [
  { id: "doc_brand", title: "Brand guidelines", body: "Teal and sand. Headlines in Fraunces, body in Inter.", notes: "The agency invoice for this is disputed." },
  { id: "doc_roadmap", title: "2027 roadmap", body: "Q1 brand refresh, Q2 new site, Q3 shop.", notes: "Do not share the Q3 date with vendors." },
  { id: "doc_salaries", title: "Salary bands", body: "Designer: 70–90k. Lead: 95–120k.", confidential: true },
];
