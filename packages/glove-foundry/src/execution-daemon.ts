/** A separate process owns Station's daemon, queue, schedules and child runners. */
import { pathToFileURL } from "node:url";
import type { Run } from "station-signal";
import type { FoundryApplication } from "./application.js";
import { FOUNDRY_APPLICATION_ENV } from "./definition.js";
import { ExecutionCore, Told } from "./execution-core.js";
import type { DaemonRequest, DaemonResponse, ExecutionEvent, GivenToFactories } from "./execution-protocol.js";
import { FOUNDRY_FACTORIES_ENV } from "./factories/process-env.js";
import { requestOnly } from "./live-queue.js";
import { sparingly, surviveUncaught } from "./uncaught.js";

let core: Promise<ExecutionCore> | undefined;

/** `then` runs once the message is written, so closing the channel after it can't drop it (#208). */
function send(message: DaemonResponse, then?: () => void) {
  if (!process.connected || !process.send) { then?.(); return; }
  process.send(message, undefined, {}, () => then?.());
}

/** Runs as the events of their output name them. Station has one object for a run for as long as its process lives. */
const speaking = new WeakMap<Run, Run>();

/**
 * An event as the runtime gets it. All of it is copied on its way there, and a
 * run says something for each piece of a reply that streams. So who the run is
 * for goes with it, and what the run was given doesn't. Only the end of a run
 * comes with its whole request.
 */
function forRuntime(event: ExecutionEvent, value: unknown): unknown {
  const run = (value as { run?: Run }).run;
  if (!run) return value;
  if (event === "onRunCompleted" || event === "onRunFailed" || event === "onRunCancelled") {
    return { ...(value as object), run: { ...run, input: requestOnly(run.input) } };
  }
  let speaker = speaking.get(run);
  if (!speaker) {
    speaker = { ...run, input: requestOnly(run.input, ({ message: _message, payload: _payload, context: _context, ...request }) => request) };
    speaking.set(run, speaker);
  }
  return { ...(value as object), run: { ...speaker, status: run.status } };
}

/** The process of a run finds in here what its factory was given, and takes it away at once. */
function give(given: GivenToFactories) {
  const before = JSON.parse(process.env[FOUNDRY_FACTORIES_ENV] || "{}") as GivenToFactories;
  process.env[FOUNDRY_FACTORIES_ENV] = JSON.stringify({ ...before, ...given });
}

async function stop() {
  await (await core?.catch(() => undefined))?.stop();
}

process.on("message", ({ id, command }: DaemonRequest) => {
  void (async () => {
    let value: unknown;
    if (command.method === "init") {
      if (core) throw new Error("Execution daemon is already initialized.");
      const applicationFile = process.env[FOUNDRY_APPLICATION_ENV];
      give(command.options.given);
      const starting = core = (async () => {
        const application = applicationFile ? (await import(pathToFileURL(applicationFile).href)).default as FoundryApplication : undefined;
        return ExecutionCore.start({
          init: command.options, station: true, application,
          emit: (event, detail) => send({ event, value: forRuntime(event, detail) }),
          gone: (id) => send({ gone: id }),
        });
      })();
      value = (await starting).left;
      // It has loaded every agent's module. What one of them left running must
      // not end the process that starts the runs of all.
      const uncaught = sparingly((error) => send({ uncaught: error }));
      surviveUncaught((cause) => uncaught(cause, "daemon"));
    } else if (command.method === "stop") {
      await stop();
      value = null;
    } else {
      if (!core) throw new Error("Execution daemon is not initialized.");
      if (command.method === "define") give(command.given);
      value = await (await core).handle(command);
    }
    send({ id, value }, command.method === "stop" ? () => { if (process.connected) process.disconnect?.(); } : undefined);
  })().catch((cause: unknown) => {
    // Do not serialize arbitrary SDK/config errors (they may include credentials).
    send({ id, error: cause instanceof Told ? cause.message : `Execution daemon ${command.method} failed. Inspect daemon health before repeating mutations.` });
  });
});
process.once("disconnect", () => { void stop().finally(() => process.exit(0)); });
process.once("SIGTERM", () => { void stop().finally(() => process.exit(0)); });
