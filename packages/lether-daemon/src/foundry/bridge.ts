/**
 * Glove Foundry in letherd: a `FoundryRuntime` and `FoundryServer` beside the
 * daemon's own API, so Foundry's client, REST and run API, approvals and
 * inspector can drive Lether sessions.
 *
 * Mapping: an instance of the `lether` definition is Lether on one checkout
 * (`context.root`, optional `mode`, `trust`, `model`); a conversation is a
 * daemon session (found by the label `foundry:<conversationId>`, continued
 * from its saved Lether session after the daemon restarts); a run is one
 * turn; a Lether approval is a Foundry approval. Foundry's data lives in
 * `FileFoundryDataAdapter` at `<home>/.lether/state/foundry.json`.
 *
 * The Foundry server listens on its own loopback port and takes the daemon's
 * token through `requestAuthorization`. Roots still go through the daemon's
 * allowlist: a run opens its session with the daemon's API.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { defineApplication, discoverAgents, FileFoundryDataAdapter, FoundryRuntime, FoundryServer } from "glove-foundry";
import { createFoundryClient } from "glove-foundry/client";
import { bearer, tokenMatches } from "../auth.js";
import type { Daemon } from "../daemon.js";
import { APPROVAL_WAIT_ENV, DAEMON_HOME_ENV } from "./run.js";

export interface FoundryBridgeOptions {
  /** Default 0: a free port, written to `daemon.json` as `foundryPort`. */
  port?: number;
  /** How long a run waits for a Foundry decision before the Lether call is denied. Default 10 minutes. */
  approvalWaitMs?: number;
  /** Default `<home>/.lether/state/foundry.json`. */
  dataFile?: string;
  /** Foundry execution settings. */
  execution?: { maxConcurrent?: number; pollIntervalMs?: number; idlePollIntervalMs?: number };
}

export interface FoundryBridge {
  readonly url: string;
  readonly port: number;
  readonly runtime: FoundryRuntime;
  /** A Foundry client that carries the daemon's token. */
  client(): ReturnType<typeof createFoundryClient>;
  close(): Promise<void>;
}

/** The directory holding `lether/agent.(ts|js)`: beside this module in the sources, under `foundry/` in the build. */
function agentsDirectory(): string {
  for (const candidate of ["./agents", "./foundry/agents"]) {
    const directory = fileURLToPath(new URL(candidate, import.meta.url));
    if (existsSync(join(directory, "lether"))) return directory;
  }
  throw new Error("The lether Foundry agent definition was not found next to letherd.");
}

export async function startFoundryBridge(daemon: Daemon, options: FoundryBridgeOptions = {}): Promise<FoundryBridge> {
  // Runs happen in child processes that inherit this environment at the runtime's start.
  const current = process.env[DAEMON_HOME_ENV];
  if (current !== undefined && current !== daemon.home) {
    throw new Error(`This process already bridges Foundry for the letherd at ${current}; one bridge per process.`);
  }
  process.env[DAEMON_HOME_ENV] = daemon.home;
  const approvalWaitMs = options.approvalWaitMs ?? 10 * 60_000;
  process.env[APPROVAL_WAIT_ENV] = String(approvalWaitMs);
  const agentsDir = agentsDirectory();
  const agents = await discoverAgents({ agentsDir });
  const token = daemon.token;
  const data = new FileFoundryDataAdapter({ file: options.dataFile ?? join(daemon.home, ".lether", "state", "foundry.json") });
  const application = defineApplication({
    name: "lether",
    data,
    requestAuthorization: {
      identifier: "letherd-token",
      challenge: 'Bearer realm="letherd"',
      authorize: (input) => Effect.succeed(tokenMatches(token, bearer(input.authorization))),
    },
    approvals: { waitMs: approvalWaitMs },
  });
  const runtime = new FoundryRuntime({
    rootDir: agentsDir,
    agents,
    application,
    config: {
      execution: {
        // A retried run would run the Lether turn again; a failed turn is reported, not repeated.
        maxAttempts: 1,
        maxConcurrent: options.execution?.maxConcurrent ?? 8,
        ...(options.execution?.pollIntervalMs !== undefined ? { pollIntervalMs: options.execution.pollIntervalMs } : {}),
        ...(options.execution?.idlePollIntervalMs !== undefined ? { idlePollIntervalMs: options.execution.idlePollIntervalMs } : {}),
      },
    },
  });
  let server: FoundryServer | undefined;
  try {
    await runtime.start();
    server = new FoundryServer(runtime, { host: "127.0.0.1", port: options.port ?? 0 });
    const listening = await server.listen();
    let closing: Promise<void> | undefined;
    const started = server;
    const bridge: FoundryBridge = {
      url: listening.url,
      port: listening.port,
      runtime,
      client: () => createFoundryClient({
        baseUrl: listening.url,
        authorization: { identifier: "letherd-token", headers: () => ({ authorization: `Bearer ${token}` }) },
      }),
      close: () => closing ??= (async () => {
        try {
          await started.close();
        } finally {
          await runtime.stop();
          if (process.env[DAEMON_HOME_ENV] === daemon.home) {
            delete process.env[DAEMON_HOME_ENV];
            delete process.env[APPROVAL_WAIT_ENV];
          }
        }
      })(),
    };
    daemon.updateInfo({ foundryPort: listening.port });
    daemon.onClose(() => bridge.close());
    return bridge;
  } catch (cause) {
    await server?.close().catch(() => undefined);
    await runtime.stop().catch(() => undefined);
    if (process.env[DAEMON_HOME_ENV] === daemon.home) {
      delete process.env[DAEMON_HOME_ENV];
      delete process.env[APPROVAL_WAIT_ENV];
    }
    throw cause;
  }
}
