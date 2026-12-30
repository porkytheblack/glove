/** A separate process owns Station's daemon, queue, schedules and child runners. */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createStation, MemoryKeyStorage, MemoryLogStorage, type StationInstance } from "station-daemon/server";
import { resolveConfig } from "station-daemon";
import { StationClient, StationApiError } from "station-client";
import { configure, notifyLocalEnqueue, type AnySignal, type SignalQueueAdapter, type SignalSubscriber } from "station-signal";
import { ScheduleMemoryAdapter } from "station-schedules";
import { MemoryEnvStorage } from "station-env";
import type { FoundryApplication } from "./application.js";
import type { FoundryStationResources } from "./station.js";
import { FOUNDRY_APPLICATION_ENV, internalAgentName } from "./definition.js";
import { executionEvents, type DaemonRequest, type DaemonResponse } from "./execution-protocol.js";
import { PARKED_UNTIL, forgetOldRuns, forgetRunsOf, listRuns, openRunQueue, owedRuns, takeOver } from "./run-queue.js";

let station: StationInstance | undefined;
let client: StationClient | undefined;
let queue: SignalQueueAdapter;
const DAY_MS = 24 * 3_600_000;
// Foundry's controller owns schedules (durably, through its data adapter);
// Station's own scheduler stays empty.
const schedules = new ScheduleMemoryAdapter();
const definitions = new Map<string, AnySignal>();
let stopping: Promise<void> | undefined;
let resources: FoundryStationResources | undefined;
/** An error in words of Foundry's own, which can be passed on. Any other may hold a credential. */
class Told extends Error {}
/** The application's queue. Why it can't be opened is told by its code alone. */
async function openQueue(application: FoundryApplication | undefined): Promise<SignalQueueAdapter> {
  try {
    return await openRunQueue(application?.runQueue);
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    throw new Told(`The application's runQueue can't be opened${typeof code === "string" && /^\w+$/.test(code) ? ` (${code})` : ""}.`);
  }
}
/** `then` runs once the message is written, so closing the channel after it can't drop it (#208). */
function send(message: DaemonResponse, then?: () => void) {
  if (!process.connected || !process.send) { then?.(); return; }
  process.send(message, undefined, {}, () => then?.());
}
async function stop() {
  return stopping ??= (async () => { if (station) await station.stop();
    else await Promise.allSettled([resources?.browser?.close(), resources?.sandbox?.close()]); })();
}
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No daemon port available.");
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}
process.on("message", (message: DaemonRequest) => {
  void (async () => {
    const command = message.command;
    let value: unknown;
    switch (command.method) {
      case "init": {
        if (station) throw new Error("Execution daemon is already initialized.");
        const options = command.options;
        const signals = join(options.directory, "signals");
        await mkdir(signals, { recursive: true, mode: 0o700 });
        await writeFile(join(signals, "package.json"), '{"type":"module"}', { mode: 0o600 });
        for (const [index, agent] of options.agents.entries()) {
          const entry = join(signals, `${index}.js`);
          await writeFile(entry,
            `import { loadExecutionAgent } from ${JSON.stringify(pathToFileURL(options.loader).href)};\nexport default await loadExecutionAgent(${JSON.stringify(agent.route)}, ${JSON.stringify(agent.filePath)}${agent.agentsDir ? `, ${JSON.stringify(agent.agentsDir)}` : ""});\n`, { mode: 0o600 });
          const signal = (await import(pathToFileURL(entry).href)).default as AnySignal;
          definitions.set(signal.name, signal);
        }
        const subscribers = Object.fromEntries(executionEvents.map(event => [event, (value: unknown) => send({ event, value })])) as SignalSubscriber;
        const applicationFile = process.env[FOUNDRY_APPLICATION_ENV];
        const application = applicationFile ? (await import(pathToFileURL(applicationFile).href)).default as FoundryApplication : undefined;
        const daemon = application?.daemon;
        if (daemon && daemon.kind !== "station") throw new Error("Unsupported daemon adapter.");
        const settings = daemon?.options;
        queue = await openQueue(application);
        const left = await takeOver(queue);
        await forgetOldRuns(queue);
        // One that fails is made up for by the next.
        setInterval(() => void forgetOldRuns(queue).catch(() => {}), DAY_MS).unref();
        resources = await settings?.resources?.();
        const port = settings?.port ?? await freePort();
        station = await createStation(resolveConfig({
          host: "127.0.0.1", port, stationDir: join(options.directory, "station"),
          signalsDir: signals, adapter: queue, scheduleAdapter: schedules,
          ...(settings ? { network: { stationId: settings.stationId, name: settings.name ?? settings.stationId } } : {}),
          ...(resources ? { execution: { ...resources, token: randomBytes(32).toString("hex") } } : {}),
          envStorage: new MemoryEnvStorage(), logStorage: new MemoryLogStorage(),
          auth: { username: "foundry", password: randomBytes(32).toString("hex"), keyStorage: new MemoryKeyStorage() },
          subscribers: { signal: [subscribers] }, runner: options.runner,
        }), options.rootDir);
        const key = await station.keyStore!.create("foundry-execution", ["trigger", "read", "cancel"]);
        client = new StationClient({ url: `http://127.0.0.1:${port}`, token: key.key });
        await station.start();
        await client.connect();
        for (const agent of options.agents) {
          const name = internalAgentName(agent.route);
          await client.request("GET", `/signals/${encodeURIComponent(name)}`);
        }
        if (settings?.onReady) {
          // Station 3 requires operator/admin scope for its local resource gateway.
          // Expose this only to the trusted application callback, never model context.
          const resourceKey = await station.keyStore!.create("foundry-resources", ["admin"]);
          await settings.onReady({ url: `http://127.0.0.1:${port}`, stationId: settings.stationId, token: resourceKey.key });
        }
        configure({ adapter: queue });
        value = left;
        break;
      }
      case "trigger": {
        const definition = definitions.get(command.name);
        if (!definition) throw new Error("Unknown agent definition.");
        if (command.parked) {
          // A parked run waits for its conversation: it exists (so callers can
          // wait on it) but is not due until "release" makes it due.
          const input = definition.inputSchema.parse(command.input);
          const id = queue.generateId();
          await queue.addRun({
            id, signalName: definition.name, kind: "trigger", input: JSON.stringify(input),
            status: "pending", attempts: 0, maxAttempts: definition.maxAttempts,
            timeout: definition.timeout, createdAt: new Date(), nextRunAt: PARKED_UNTIL,
          });
          value = id;
          break;
        }
        // Native enqueue preserves schema validation, local wakeups and large
        // multimodal envelopes without the public HTTP API's 5 MiB body cap.
        value = await definition.trigger(command.input);
        break;
      }
      case "release": {
        const run = await queue.getRun(command.id);
        if (!run || run.status !== "pending") { value = false; break; }
        const definition = definitions.get(run.signalName);
        if (!definition) throw new Error("Unknown agent definition.");
        await queue.updateRun(command.id, {
          input: JSON.stringify(definition.inputSchema.parse(command.input)),
          nextRunAt: undefined,
        });
        notifyLocalEnqueue();
        value = true;
        break;
      }
      case "get": value = await queue.getRun(command.id); break;
      case "list": value = await listRuns(queue, command); break;
      case "owed": value = await owedRuns(queue, command.open); break;
      case "drop":
        await queue.updateRun(command.id, { status: "cancelled", completedAt: new Date(), nextRunAt: undefined, error: command.reason });
        value = null;
        break;
      case "forget": await forgetRunsOf(queue, command); value = null; break;
      case "cancel":
        try { await client!.request("POST", `/runs/${encodeURIComponent(command.id)}/cancel`, {}); value = true; }
        catch (error) { if (error instanceof StationApiError && ["cannot_cancel", "not_found"].includes(error.code)) value = false; else throw error; }
        break;
      case "ping": value = Boolean(client && (await client.health()).ok); break;
      case "stop": await stop(); value = null; break;
    }
    send({ id: message.id, value }, command.method === "stop" ? () => { if (process.connected) process.disconnect?.(); } : undefined);
  })().catch((cause: unknown) => {
    // Do not serialize arbitrary SDK/config errors (they may include credentials).
    send({ id: message.id, error: cause instanceof Told ? cause.message : `Execution daemon ${message.command.method} failed. Inspect daemon health before repeating mutations.` });
  });
});
process.once("disconnect", () => { void stop().finally(() => process.exit(0)); });
process.once("SIGTERM", () => { void stop().finally(() => process.exit(0)); });
