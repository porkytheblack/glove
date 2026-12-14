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

// A reader that went away (`lether --help | head -1`) is EPIPE on the next write: where a run is
// writing, the headless code stops the run; anywhere else it must just not crash the process.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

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

// Node leaves when nothing keeps its event loop alive, even while main still waits (a close held
// up by an unref'd timer): that must not look like success.
let settled = false;
process.on("exit", (code) => {
  if (settled || code !== 0) return;
  try { process.stderr.write("lether: stopped before the session finished closing.\n"); } catch { /* stderr is gone */ }
  process.exitCode = 1;
});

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
    settled = true;
    process.exitCode = code;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    // stdin left open by a terminal would keep the process alive after a headless run.
    if (process.stdin.isTTY) process.stdin.pause();
  },
  (error) => {
    settled = true;
    process.stderr.write(`lether: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
