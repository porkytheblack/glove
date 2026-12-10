#!/usr/bin/env node
/**
 * The real process around `main`: its streams, environment and directory,
 * SIGINT and SIGTERM turned into an abort (a second signal exits at once),
 * and the exit code.
 */
import { main } from "./run.js";

// node:sqlite and the proxy agent announce themselves as experimental on every run: noise on a CLI's stderr.
process.removeAllListeners("warning");
process.on("warning", (warning: Error & { code?: string }) => {
  if (warning.name === "ExperimentalWarning" || warning.code === "UNDICI-EHPA") return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

const controller = new AbortController();
let signals = 0;
const onSignal = (signal: NodeJS.Signals) => {
  signals++;
  if (signals > 1) {
    process.stderr.write(`lether: ${signal} again; exiting without waiting for the session to close.\n`);
    process.exit(130);
  }
  process.stderr.write(`lether: stopping (${signal}); press Ctrl-C again to exit at once.\n`);
  controller.abort(new Error(`Interrupted by ${signal}.`));
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);

main(process.argv.slice(2), {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  cwd: process.cwd(),
  signal: controller.signal,
  isTTY: Boolean(process.stdin.isTTY),
}).then(
  (code) => {
    process.exitCode = code;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    // stdin left open by a terminal would keep the process alive after a headless run.
    if (process.stdin.isTTY) process.stdin.pause();
  },
  (error) => {
    process.stderr.write(`lether: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
