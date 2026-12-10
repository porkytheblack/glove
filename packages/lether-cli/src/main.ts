#!/usr/bin/env node
import { main } from "./run.js";

main(process.argv.slice(2), { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env, cwd: process.cwd() }).then(
  (code) => { process.exitCode = code; },
  (error) => {
    process.stderr.write(`lether: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
