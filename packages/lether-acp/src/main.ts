#!/usr/bin/env node
import { runAcp } from "./agent.js";

runAcp({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd() }).then(
  (code) => { process.exitCode = code; },
  (error) => {
    process.stderr.write(`lether-acp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
