import assert from "node:assert/strict";
import { test } from "node:test";
import { signal, z, type AnySignal } from "station-signal";
import { RunHost, type RunReport } from "../src/run-host.js";

const order = (signalName: string) => ({ signalName, input: "{}", env: { STATION_SIGNAL_RUN_ID: "run" } });
const moment = (ms = 20) => new Promise((done) => setTimeout(done, ms));

function host(work: () => Promise<void> | void): RunHost {
  const own = signal("work").input(z.object({})).run(async () => { await work(); }) as unknown as AnySignal;
  return new RunHost({ rootDir: process.cwd(), agents: [], given: {}, env: {}, signals: new Map([["work", own]]) });
}

test("a run that is stopped before its definition is there doesn't begin", async () => {
  for (const how of ["stop", "drop"] as const) {
    let began = 0;
    const heard: RunReport[] = [];
    const runs = host(() => { began++; });
    runs.start("a", order("work"), (report) => heard.push(report));
    runs[how]("a");
    await moment();
    assert.equal(began, 0, how);
    // One that is still listened to is over all the same.
    if (how === "drop") assert.deepEqual(heard, []);
    else {
      assert.deepEqual(heard.map((report) => report.type === "message" ? report.message.type : report.type), ["run:failed", "exit"]);
      assert.deepEqual(heard.at(-1), { type: "exit", code: 1 });
    }
    runs.close();
  }
});

test("code that a run leaves behind can't end the process after the runs are closed", async () => {
  const exit = process.exit;
  const exits: unknown[] = [];
  process.exit = ((code: unknown) => { exits.push(code); }) as typeof process.exit;
  const uncaught: unknown[] = [];
  const hear = (cause: unknown): void => { uncaught.push(cause); };
  process.on("uncaughtException", hear);
  try {
    let left = 0;
    const heard: RunReport[] = [];
    const runs = host(() => {
      setTimeout(() => { left++; process.exit(23); }, 30);
      setTimeout(() => { left++; throw new Error("too late"); }, 30);
    });
    runs.start("a", order("work"), (report) => heard.push(report));
    await moment(10);
    assert.deepEqual(heard.at(-1), { type: "exit", code: 0 }, "the run is over");
    runs.close();
    await moment(60);
    assert.deepEqual([left, exits, uncaught], [2, [], []]);
    process.exit(7);
    assert.deepEqual(exits, [7], "what isn't a run's does what it always did");
  } finally {
    process.exit = exit;
    process.off("uncaughtException", hear);
  }
});

test("runs are kept apart again when something else took over in between", async () => {
  const exit = process.exit;
  const exits: unknown[] = [];
  const mine = ((code: unknown) => { exits.push(code); }) as typeof process.exit;
  try {
    for (const round of [1, 2]) {
      process.exit = mine;
      const heard: RunReport[] = [];
      const runs = host(() => { process.exit(round); });
      runs.start("a", order("work"), (report) => heard.push(report));
      await moment();
      assert.deepEqual([heard.at(-1), exits], [{ type: "exit", code: round }, []]);
      runs.close();
    }
  } finally { process.exit = exit; }
});
