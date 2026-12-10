/**
 * `startDaemon`: letherd as a library. It takes the lock for the home,
 * listens on loopback, writes `daemon.json` and serves the API until `close`.
 *
 * Signals are the bin's business: the library never installs a handler, so
 * an embedder (or a test) decides when to stop.
 */
import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import type { AddressInfo } from "node:net";
import type { ModelChoice, SurfaceOptions } from "lether";
import { allowedHostHeaders, isLoopbackHost, newToken } from "./auth.js";
import { acquireLock, removeDaemonFile, writeDaemonFile, type DaemonInfo, type DaemonLock } from "./daemon-file.js";
import { createApiHandler } from "./server.js";
import { SessionManager } from "./sessions.js";

export interface DaemonOptions {
  /** The user's home; `daemon.json` goes in `<home>/.lether`. Default: the real home. */
  home?: string;
  /** Default 127.0.0.1. Anything else needs `allowNonLoopback`. */
  host?: string;
  /** Default 0: the system picks a free port, written to `daemon.json`. */
  port?: number;
  /** Required to bind anything but loopback. The token still guards every request. */
  allowNonLoopback?: boolean;
  /** Project roots sessions may be opened in or under. Empty (the default) refuses every root. */
  roots?: ReadonlyArray<string>;
  /** The model for a name a request or the project settings give; `undefined` asks for the default. */
  resolveModel: (name: string | undefined) => ModelChoice | undefined;
  maxSessions?: number;
  idleMs?: number;
  maxQueue?: number;
  interactionTimeoutMs?: number;
  /** How long a request may wait with no client attached before it is cancelled. Default 60 s; 0 turns it off. */
  unattendedMs?: number;
  persist?: boolean;
  watch?: boolean;
  semantic?: boolean;
  persistAlwaysAllow?: boolean;
  /** Request bodies above this many bytes are refused with 413. Default 1 MiB. */
  maxBodyBytes?: number;
  /** Origins a browser page may call from. Default none: any request with an Origin header is refused. */
  allowedOrigins?: ReadonlyArray<string>;
  /** More Host header values to answer to, as "name:port". */
  allowedHosts?: ReadonlyArray<string>;
  /** Write `daemon.json`. Default true. */
  writeFile?: boolean;
  heartbeatMs?: number;
  surface?: Partial<Omit<SurfaceOptions, "root" | "home" | "model" | "resolveModel" | "trust" | "session" | "interactions">>;
}

export interface Daemon {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly home: string;
  readonly info: DaemonInfo;
  readonly sessions: SessionManager;
  /** The lock was taken over from a daemon that had died. */
  readonly tookOverFrom?: number;
  /** Add fields to `daemon.json` (the Foundry bridge adds its port). */
  updateInfo(extra: Partial<Pick<DaemonInfo, "foundryPort">>): void;
  /** Register work to stop before sessions close (the Foundry bridge). */
  onClose(stop: () => Promise<void>): void;
  /** Stop listening, close every session, remove `daemon.json` and the lock. Safe to call twice. */
  close(): Promise<void>;
}

export const VERSION: string = (() => {
  try {
    return (createRequire(import.meta.url)("../package.json") as { version: string }).version;
  } catch {
    return "0.0.0";
  }
})();

export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const home = options.home ?? homedir();
  const host = options.host ?? "127.0.0.1";
  if (!isLoopbackHost(host) && !options.allowNonLoopback) {
    throw new Error(`letherd binds loopback only; ${host} needs the explicit non-loopback option (--allow-non-loopback).`);
  }
  const lock: DaemonLock = acquireLock(home);
  const token = newToken();
  const startedAt = new Date().toISOString();
  let server: Server | undefined;
  let sessions: SessionManager | undefined;
  try {
    sessions = new SessionManager({
      home,
      roots: options.roots ?? [],
      resolveModel: options.resolveModel,
      ...(options.maxSessions !== undefined ? { maxSessions: options.maxSessions } : {}),
      ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : {}),
      ...(options.maxQueue !== undefined ? { maxQueue: options.maxQueue } : {}),
      ...(options.interactionTimeoutMs !== undefined ? { interactionTimeoutMs: options.interactionTimeoutMs } : {}),
      ...(options.unattendedMs !== undefined ? { unattendedMs: options.unattendedMs } : {}),
      ...(options.persist !== undefined ? { persist: options.persist } : {}),
      ...(options.watch !== undefined ? { watch: options.watch } : {}),
      ...(options.semantic !== undefined ? { semantic: options.semantic } : {}),
      ...(options.persistAlwaysAllow !== undefined ? { persistAlwaysAllow: options.persistAlwaysAllow } : {}),
      ...(options.surface ? { surface: options.surface } : {}),
    });
    const hosts = new Set<string>();
    const context = {
      token, hosts, origins: new Set(options.allowedOrigins ?? []),
      maxBodyBytes: options.maxBodyBytes ?? 1024 * 1024,
      sessions, version: VERSION, startedAt,
      ...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
    };
    server = createServer({ requestTimeout: 0 }, createApiHandler(context));
    // Clients hold event streams open for as long as a session lives.
    server.keepAliveTimeout = 5_000;
    const listening = server;
    await new Promise<void>((resolveListen, reject) => {
      listening.once("error", reject);
      listening.listen(options.port ?? 0, host, () => {
        listening.removeListener("error", reject);
        resolveListen();
      });
    });
    const port = (server.address() as AddressInfo).port;
    for (const value of allowedHostHeaders(host, port, options.allowedHosts)) hosts.add(value);
    let info: DaemonInfo = { pid: process.pid, port, host, token, startedAt, version: VERSION };
    if (options.writeFile !== false) writeDaemonFile(home, info);

    const stops: Array<() => Promise<void>> = [];
    let closing: Promise<void> | undefined;
    const manager = sessions;
    const daemon: Daemon = {
      url: `http://${host.includes(":") ? `[${host}]` : host}:${port}`,
      host, port, token, home,
      get info() { return info; },
      sessions: manager,
      ...(lock.tookOverFrom !== undefined ? { tookOverFrom: lock.tookOverFrom } : {}),
      updateInfo(extra) {
        info = { ...info, ...extra };
        if (options.writeFile !== false) writeDaemonFile(home, info);
      },
      onClose(stop) {
        stops.push(stop);
      },
      close: () => closing ??= (async () => {
        const failures: unknown[] = [];
        await new Promise<void>((resolveClose) => {
          listening.close(() => resolveClose());
          // Event streams and keep-alive sockets would hold the server open.
          listening.closeAllConnections();
        });
        for (const stop of stops.reverse()) {
          try { await stop(); } catch (cause) { failures.push(cause); }
        }
        try { await manager.closeAll(); } catch (cause) { failures.push(cause); }
        if (options.writeFile !== false) removeDaemonFile(home, token);
        lock.release();
        if (failures.length) throw new AggregateError(failures, "letherd did not stop cleanly.");
      })(),
    };
    return daemon;
  } catch (cause) {
    if (server?.listening) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
    await sessions?.closeAll().catch(() => undefined);
    lock.release();
    throw cause;
  }
}
