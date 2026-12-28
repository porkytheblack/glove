import { mkdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FoundryCoreCommand } from "./core-tools.js";
import { createExclusiveFile } from "./exclusive-file.js";
import { isVaultWork, type FoundryVaultCommand } from "./vaults.js";

export const FOUNDRY_CORE_COMMAND_DIRECTORY_ENV =
  "GLOVE_FOUNDRY_CORE_COMMAND_DIRECTORY";

const REQUEST_SUFFIX = ".request.json";
const CLAIM_SUFFIX = ".claim";
const CANCELLATION_SUFFIX = ".cancellation.json";
const RESULT_SUFFIX = ".result.json";
const COMMAND_ID = /^command_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Commands that the runtime reads here in full. The event that everybody can see leaves out what they carry. */
type PrivateCommand = Extract<FoundryCoreCommand, { readonly type: "transmit" }> | FoundryVaultCommand;

export interface FoundryCoreCommandRequest {
  readonly id: string;
  readonly runId: string;
  /**
   * "transmit" and "vault" carry their command privately; "agent.message" and
   * "mesh" calls wait for the parent's answer.
   */
  readonly type: PrivateCommand["type"] | "agent.message" | "mesh" | "report" | "records";
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly command?: PrivateCommand;
}

type FoundryCoreCommandResult =
  | {
      readonly id: string;
      readonly status: "success";
      readonly output?: unknown;
      readonly resolvedAt: string;
    }
  | {
      readonly id: string;
      readonly status: "error";
      readonly error: string;
      readonly resolvedAt: string;
    };

interface FoundryCoreCommandCancellation {
  readonly id: string;
  readonly status: "cancelled" | "expired";
  readonly cancelledAt: string;
}

function commandPath(directory: string, id: string, suffix: string): string {
  if (!COMMAND_ID.test(id)) throw new Error("Invalid Foundry core command id.");
  return join(directory, `${id}${suffix}`);
}

async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
}

/** What each private command carries, besides the ids of who sends it. */
const CARRIED: { readonly [Type in PrivateCommand["type"]]: (command: Readonly<Record<string, unknown>>) => boolean } = {
  transmit: (command) => typeof command.routeId === "string" && "payload" in command,
  vault: (command) => isVaultWork(command.work),
};

function requestRecord(value: unknown): FoundryCoreCommandRequest | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<FoundryCoreCommandRequest>;
  const valid = typeof item.id === "string" && COMMAND_ID.test(item.id)
    && typeof item.runId === "string"
    && (item.type === "transmit" || item.type === "vault" || item.type === "agent.message" || item.type === "mesh")
    && typeof item.requestedAt === "string"
    && typeof item.expiresAt === "string";
  if (!valid) return null;
  if (item.command !== undefined) {
    const command = item.command as unknown as Readonly<Record<string, unknown>>;
    if (
      !command || typeof command !== "object"
      || (item.type !== "transmit" && item.type !== "vault")
      || command.type !== item.type
      || command.id !== item.id
      || typeof command.definitionId !== "string"
      || typeof command.agentId !== "string"
      || typeof command.conversationId !== "string"
      || typeof command.workspaceId !== "string"
      || !CARRIED[item.type](command)
    ) return null;
  }
  return item as FoundryCoreCommandRequest;
}

/** What a run waits for, in the sentences that say it came to nothing. */
function nameOf(type: FoundryCoreCommandRequest["type"]): string {
  return type === "mesh" ? "The mesh call" : type === "vault" ? "The call to the vault" : "Foundry transmission call";
}

function resultRecord(value: unknown): FoundryCoreCommandResult | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<FoundryCoreCommandResult>;
  if (
    typeof item.id !== "string"
    || !COMMAND_ID.test(item.id)
    || typeof item.resolvedAt !== "string"
  ) return null;
  if (item.status === "success") return item as FoundryCoreCommandResult;
  return item.status === "error" && typeof item.error === "string"
    ? item as FoundryCoreCommandResult
    : null;
}

function cancellationRecord(value: unknown): FoundryCoreCommandCancellation | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<FoundryCoreCommandCancellation>;
  return typeof item.id === "string" && COMMAND_ID.test(item.id)
    && (item.status === "cancelled" || item.status === "expired")
    && typeof item.cancelledAt === "string"
    ? item as FoundryCoreCommandCancellation
    : null;
}

function jsonValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value)) as unknown;
}

/** Persist a private execution command before emitting its small observable event. */
export async function createFoundryCoreCommandRequest(
  directory: string,
  input: {
    readonly id: string;
    readonly runId: string;
    readonly type: FoundryCoreCommandRequest["type"];
    readonly timeoutMs?: number;
    readonly command?: PrivateCommand;
  },
): Promise<FoundryCoreCommandRequest> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const requestedAt = new Date();
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 300_000, 1_000), 600_000);
  const request: FoundryCoreCommandRequest = Object.freeze({
    id: input.id,
    runId: input.runId,
    type: input.type,
    requestedAt: requestedAt.toISOString(),
    expiresAt: new Date(requestedAt.getTime() + timeoutMs).toISOString(),
    ...(input.command ? { command: jsonValue(input.command) as PrivateCommand } : {}),
  });
  await createExclusiveFile(
    commandPath(directory, request.id, REQUEST_SUFFIX),
    `${JSON.stringify(request)}\n`,
  );
  return request;
}

/** Read the private marker without exposing this bridge in public definitions. */
export async function getFoundryCoreCommandRequest(
  directory: string,
  id: string,
): Promise<FoundryCoreCommandRequest | null> {
  return requestRecord(await readJson(commandPath(directory, id, REQUEST_SUFFIX)));
}

/** Claim execution exactly once if an agent is awaiting this command. */
export async function claimFoundryCoreCommandRequest(
  directory: string,
  id: string,
): Promise<boolean> {
  try {
    await createExclusiveFile(
      commandPath(directory, id, CLAIM_SUFFIX),
      `${new Date().toISOString()}\n`,
    );
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw cause;
  }
}

/** Settle an awaited command. Exclusive creation preserves the first result. */
export async function settleFoundryCoreCommandRequest(
  directory: string,
  id: string,
  outcome:
    | { readonly status: "success"; readonly output?: unknown }
    | { readonly status: "error"; readonly error: string },
): Promise<void> {
  const result: FoundryCoreCommandResult = outcome.status === "success"
    ? Object.freeze({
        id,
        status: "success",
        ...(outcome.output !== undefined ? { output: jsonValue(outcome.output) } : {}),
        resolvedAt: new Date().toISOString(),
      })
    : Object.freeze({
        id,
        status: "error",
        error: outcome.error,
        resolvedAt: new Date().toISOString(),
      });
  try {
    await createExclusiveFile(
      commandPath(directory, id, RESULT_SUFFIX),
      `${JSON.stringify(result)}\n`,
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
  }
}

async function cancelFoundryCoreCommandRequest(
  directory: string,
  id: string,
  status: FoundryCoreCommandCancellation["status"],
): Promise<void> {
  const cancellation: FoundryCoreCommandCancellation = Object.freeze({
    id,
    status,
    cancelledAt: new Date().toISOString(),
  });
  try {
    await createExclusiveFile(
      commandPath(directory, id, CANCELLATION_SUFFIX),
      `${JSON.stringify(cancellation)}\n`,
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
  }
}

/** Abort a parent-owned adapter when the calling run stops or its wait expires. */
export async function monitorFoundryCoreCommandRequest(
  directory: string,
  request: FoundryCoreCommandRequest,
  delivery: AbortController,
  stopped: AbortSignal,
): Promise<void> {
  while (!stopped.aborted && !delivery.signal.aborted) {
    const cancellation = cancellationRecord(
      await readJson(commandPath(directory, request.id, CANCELLATION_SUFFIX)),
    );
    if (cancellation) {
      delivery.abort(new Error(`${nameOf(request.type)} ${cancellation.status === "cancelled" ? "was cancelled" : "timed out"}.`));
      return;
    }
    if (Date.parse(request.expiresAt) <= Date.now()) {
      delivery.abort(new Error(`${nameOf(request.type)} timed out.`));
      return;
    }
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 50));
  }
}

/**
 * Do what a run waits for, once. `work` is told to stop when the run no longer
 * waits, and what it returns or throws is what the run gets.
 */
export async function answerFoundryCoreCommandRequest(
  directory: string,
  request: FoundryCoreCommandRequest,
  runId: string,
  work: (signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  if (!await claimFoundryCoreCommandRequest(directory, request.id)) return;
  const delivery = new AbortController();
  const monitoring = new AbortController();
  const monitor = monitorFoundryCoreCommandRequest(directory, request, delivery, monitoring.signal);
  try {
    if (request.runId !== runId) throw new Error(`${nameOf(request.type)} does not belong to this run.`);
    if (Date.parse(request.expiresAt) <= Date.now()) throw new Error(`${nameOf(request.type)} expired before delivery.`);
    await settleFoundryCoreCommandRequest(directory, request.id, { status: "success", output: await work(delivery.signal) });
  } catch (cause) {
    await settleFoundryCoreCommandRequest(directory, request.id, { status: "error", error: cause instanceof Error ? cause.message : String(cause) });
    throw cause;
  } finally {
    monitoring.abort();
    await monitor;
  }
}

/** Wait inside the agent process for the parent-owned adapter result. */
export async function waitForFoundryCoreCommandResult(
  directory: string,
  request: FoundryCoreCommandRequest,
  signal: AbortSignal,
  options: { readonly cleanup?: boolean } = {},
): Promise<unknown> {
  for (;;) {
    const result = resultRecord(
      await readJson(commandPath(directory, request.id, RESULT_SUFFIX)),
    );
    if (result) {
      if (options.cleanup) await cleanupFoundryCoreCommandRequest(directory, request.id);
      if (result.status === "error") throw new Error(result.error);
      return result.output;
    }
    if (signal.aborted) {
      await cancelFoundryCoreCommandRequest(directory, request.id, "cancelled");
      throw new Error(`${nameOf(request.type)} was cancelled.`);
    }
    if (Date.parse(request.expiresAt) <= Date.now()) {
      await cancelFoundryCoreCommandRequest(directory, request.id, "expired");
      throw new Error(`${nameOf(request.type)} timed out.`);
    }
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 50));
  }
}

/** Remove a settled private bridge exchange; cancellation records stay until runtime cleanup. */
export async function cleanupFoundryCoreCommandRequest(directory: string, id: string): Promise<void> {
  await Promise.all([
    REQUEST_SUFFIX,
    CLAIM_SUFFIX,
    RESULT_SUFFIX,
    CANCELLATION_SUFFIX,
  ].map(async (suffix) => {
    try {
      await unlink(commandPath(directory, id, suffix));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }));
}
