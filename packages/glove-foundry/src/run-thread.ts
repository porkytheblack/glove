/** A thread that runs share. The pool in run-threads.ts starts it. */
import { parentPort, workerData } from "node:worker_threads";
import { RunHost, type RunHostOptions } from "./run-host.js";
import type { ThreadCommand, ThreadReport } from "./run-threads.js";
import { sparingly, surviveUncaught } from "./uncaught.js";

const port = parentPort;
if (!port) throw new Error("A run thread is started by Foundry's runtime.");

const options = { ...workerData as RunHostOptions };
// Nobody's code is loaded yet, and none of it is to find what others were given.
delete (workerData as Partial<{ given: unknown }>).given;
// A process of its own would run in the project's folder. A thread can't change
// folders, but what it resolves a relative path against can be the project's.
process.cwd = () => options.rootDir;

const tell = (message: ThreadReport): void => port.postMessage(message);
const uncaught = sparingly((error) => tell({ type: "uncaught", error }));
const host = new RunHost(options, () => tell({ type: "lingers" }), (cause, id, agent) => uncaught(cause, "run", id, agent));
// One that no run answers for, as from a connection that all of them use, is no
// reason to end the runs on this thread.
surviveUncaught((cause) => uncaught(cause, "thread"));

port.on("message", (command: ThreadCommand) => {
  if (command.type === "run") host.start(command.id, command.order, (report) => tell({ type: "report", id: command.id, report }));
  else if (command.type === "define") host.define(command.agents, command.given);
  else if (command.type === "stop") host.stop(command.id);
  else tell({ type: "dropped", id: command.id, ignored: host.drop(command.id) });
});
tell({ type: "ready" });
