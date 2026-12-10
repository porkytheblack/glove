#!/usr/bin/env node
import { parseArgs } from "node:util";
import { runAcp } from "./agent.js";

function whole(raw: string | undefined, flag: string, max: number): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1 || Number(raw) > max) throw new Error(`${flag} ${raw}: give a whole number from 1 to ${max}.`);
  return Number(raw);
}

let maxTurns: number | undefined;
let maxOutputTokens: number | undefined;
let vision: boolean | undefined;
try {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { "max-turns": { type: "string" }, "max-output-tokens": { type: "string" }, vision: { type: "boolean" }, "no-vision": { type: "boolean" } },
    strict: true,
  });
  if (values.vision && values["no-vision"]) throw new Error("Give --vision or --no-vision, not both.");
  vision = values.vision ? true : values["no-vision"] ? false : undefined;
  maxTurns = whole(values["max-turns"], "--max-turns", 1000);
  maxOutputTokens = whole(values["max-output-tokens"], "--max-output-tokens", 1_000_000);
} catch (error) {
  process.stderr.write(`lether-acp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

runAcp({
  stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd(),
  ...(maxTurns !== undefined ? { maxTurns } : {}), ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  ...(vision !== undefined ? { vision } : {}),
}).then(
  (code) => { process.exitCode = code; },
  (error) => {
    process.stderr.write(`lether-acp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
