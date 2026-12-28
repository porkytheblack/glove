// Starting the executor: the one process that ever holds a real value. For
// the application's server or desktop program, and Node only.

import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VaultError } from "./errors.js";
import type { ChildConfig } from "./executor/config.js";
import { ownFolder, ProcessChannel, readable, type Identity } from "./executor/process.js";
import type { ExecutorChannel, VaultChannel } from "./messages.js";
import { originOf } from "./sites.js";
import type { VaultTool } from "./tools.js";
import type { TrustedKeys } from "./trust.js";

export interface HttpOptions {
  /**
   * Origins that may have a private, loopback or link-local address, such as
   * `https://nas.home.example`. The executor refuses every other one, because
   * an agent could otherwise be talked into reaching machines on your network.
   */
  readonly privateOrigins?: ReadonlyArray<string>;
  /** For a whole request, redirects included. Default 30 seconds. */
  readonly timeoutMs?: number;
  /** How many characters of a response the agent gets. Default 200,000. */
  readonly maxResponse?: number;
  /** Certificates to trust besides Node's own, as PEM text. */
  readonly ca?: string;
}

interface SharedOptions {
  /**
   * A folder for this process alone. It holds its long-term key, the
   * keyholders it trusts and, with a key service, the owners' keys. Back it
   * up only if you would hand somebody your secrets the same way.
   */
  readonly folder: string;
  /** Keyholders to trust from the start: owner → keyholder id → signing key. Without it, an owner's first keyholders are believed as they come. */
  readonly keyholders?: Readonly<Record<string, TrustedKeys>>;
  /** Accept `http://localhost` as a site. For testing only. */
  readonly testing?: boolean;
  /** Run as another operating-system user, so that a program of your own user can't read its memory or its files. Your process must be allowed to do that. */
  readonly identity?: Identity;
}

export interface ExecutorOptions extends SharedOptions {
  /** The same declarations that are given to `mountVault`. */
  readonly tools?: ReadonlyArray<VaultTool>;
  /** Files and folders the handlers load or read. Their own modules are allowed already. */
  readonly read?: ReadonlyArray<string>;
  /** Hold the owners' keys here too, so that agents can work with nobody around. Then whoever runs this can open the vault. Default false. */
  readonly keyService?: boolean;
  readonly http?: HttpOptions;
  /** For one call of an application's own tool. Default 60 seconds. */
  readonly toolTimeoutMs?: number;
  /** How long a one-time key lives, and so how long the person has to answer. Default 3 minutes. */
  readonly windowMs?: number;
}

export interface KeyServiceOptions extends SharedOptions {
  /** The executors whose releases it answers, by public key: `executor.publicKey`. */
  readonly executors: ReadonlyArray<string>;
}

export interface ExecutorProcess extends ExecutorChannel {
  /** Its long-term public key. Give it to each device when it joins, once, and have the device keep it. */
  readonly publicKey: string;
  /** The process, while it runs. */
  readonly pid: number | undefined;
}

/** Start the executor and wait until it is ready. Close it when the application ends. */
export async function startExecutor(options: ExecutorOptions): Promise<ExecutorProcess> {
  const { tools = [], http = {} } = options;
  const modules = tools.map((tool) => moduleUrl(tool));
  const own = [...modules.map((module) => fileURLToPath(module)), ...(options.read ?? [])];
  const channel = await start(options, {
    role: "executor",
    keyService: options.keyService === true,
    tools: tools.map((tool, at) => ({ name: tool.name, marks: tool.marks, module: modules[at]!, ...(tool.server ? { server: tool.server } : {}) })),
    http: {
      timeoutMs: positive(http.timeoutMs, 30_000, "http.timeoutMs"),
      maxResponse: positive(http.maxResponse, 200_000, "http.maxResponse"),
      privateOrigins: (http.privateOrigins ?? []).map(exactOrigin),
      ...(http.ca ? { ca: http.ca } : {}),
    },
    toolTimeoutMs: positive(options.toolTimeoutMs, 60_000, "toolTimeoutMs"),
    windowMs: positive(options.windowMs, 180_000, "windowMs"),
  }, (await Promise.all(own.map(readable))).flat());
  const { executor } = await channel.request({ type: "executor.hello" });
  return Object.defineProperty(channel, "publicKey", { value: executor!, enumerable: true }) as ProcessChannel & { readonly publicKey: string };
}

/**
 * Start a key service in a process of its own, apart from the executor, so
 * that a handler that goes wrong doesn't share memory with the owners' keys.
 * Give the channel to `createVault` as `keyService`.
 */
export async function startKeyService(options: KeyServiceOptions): Promise<VaultChannel> {
  if (!options.executors.length) throw new VaultError("not_set_up", "A key service needs the public key of the executor it works for.");
  const channel = await start(options, { role: "key-service", keyService: true, executors: options.executors }, []);
  await channel.request({ type: "executor.hello" });
  return channel;
}

async function start(options: SharedOptions, config: Partial<ChildConfig> & Pick<ChildConfig, "role" | "keyService">, read: ReadonlyArray<string>): Promise<ProcessChannel> {
  const folder = await ownFolder(options.folder, options.identity);
  return new ProcessChannel({
    read,
    ...(options.identity ? { identity: options.identity } : {}),
    config: {
      executors: [], tools: [], http: { timeoutMs: 0, maxResponse: 0, privateOrigins: [] }, toolTimeoutMs: 0, windowMs: 0,
      ...config, folder, keyholders: options.keyholders ?? {}, testing: options.testing === true,
    },
  });
}

function moduleUrl({ name, handler }: VaultTool): string {
  if (handler.startsWith("file:")) return handler;
  if (isAbsolute(handler)) return pathToFileURL(handler).href;
  throw new VaultError("not_set_up", `The handler of "${name}" must be a full path or a file URL, such as new URL("./handler.js", import.meta.url).`);
}

function exactOrigin(text: string): string {
  const origin = originOf(text);
  if (!origin) throw new VaultError("not_set_up", `"${text}" is not an address that can be listed in privateOrigins.`);
  return origin;
}

function positive(value: number | undefined, otherwise: number, name: string): number {
  if (value === undefined) return otherwise;
  // Timers hold no more than this, and take anything larger for no time at all.
  if (!Number.isFinite(value) || value <= 0 || value > 2 ** 31 - 1) throw new VaultError("not_set_up", `${name} must be a number of milliseconds or characters above zero.`);
  return Math.ceil(value);
}

export type { VaultToolContext, VaultToolHandler } from "./handler.js";
export type { ChannelEvent, ChannelReply, ChannelRequest, ChannelRequests, ExecutorChannel, VaultChannel } from "./messages.js";
