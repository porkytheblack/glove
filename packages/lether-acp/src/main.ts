#!/usr/bin/env node
import { parseArgs } from "node:util";
import { runAcp } from "./agent.js";

function maxTurnsFrom(argv: string[]): number | undefined {
  const { values } = parseArgs({ args: argv, options: { "max-turns": { type: "string" } }, strict: true });
  const raw = values["max-turns"];
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1 || Number(raw) > 1000) throw new Error(`--max-turns ${raw}: give a whole number from 1 to 1000.`);
  return Number(raw);
}

let maxTurns: number | undefined;
try {
  maxTurns = maxTurnsFrom(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`lether-acp: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

runAcp({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd(), ...(maxTurns !== undefined ? { maxTurns } : {}) }).then(
  (code) => { process.exitCode = code; },
  (error) => {
    process.stderr.write(`lether-acp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
