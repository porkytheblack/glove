/**
 * `runAcp`: Lether as an Agent Client Protocol agent over a pair of byte
 * streams (stdio for an editor). Built on the official SDK's stable v1
 * entrypoint: it frames newline-delimited JSON-RPC, validates every request's
 * params against the protocol schema, answers malformed input with JSON-RPC
 * errors and holds every request until `initialize` has been answered.
 *
 * stdout carries protocol messages only; everything else goes to stderr.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { canonicalRoot, hashContent, listSessions, redactSecrets, type AssembleOptions, type ModelChoice } from "lether";
import { modelCatalogue, providerModel } from "./models.js";
import { AcpSession, sessionRoot, type SessionContext } from "./session.js";

export const VERSION = "0.0.1";

export interface AcpOptions {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  env: Record<string, string | undefined>;
  /** Where `session/list` looks when the client names no directory. Sessions use the cwd the client sends. */
  cwd: string;
  /** The user's home (settings, trust, saved sessions). Default: the real one. */
  home?: string;
  /** The lead model. Default: from LETHER_MODEL, or the first provider whose key is in `env`. */
  model?: ModelChoice;
  /** A model for a name (`models.*` in the settings, LETHER_MODEL, LETHER_MODELS), asked before glove-core's provider registry. */
  resolveModel?: (name: string) => ModelChoice | undefined;
  /** The most model calls one prompt turn may make (Lether's default otherwise). */
  maxTurns?: number;
  /**
   * The output-token cap for the adapters this agent builds from the registry, also given to Lether as
   * `outputLimit`. A model passed in (`model`, `resolveModel`) keeps its own cap; Lether is still told this one.
   */
  maxOutputTokens?: number;
  /**
   * The models this agent serves take images: Lether's `vision`, so `read` shows them the images it
   * reads. It holds for whichever model the editor picks. Undefined: the settings' `vision`, else off.
   */
  vision?: boolean;
  /** Passed to every session's `assemble`: tests turn off language servers and file watching. */
  assemble?: Pick<AssembleOptions, "semantic" | "watch" | "stateDir"> & { external?: boolean };
}

const SESSION_ID = /^s_[0-9a-z]{1,16}_[0-9a-f]{8}$/;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Run the agent until the client closes the connection; resolves the exit code. */
export async function runAcp(options: AcpOptions): Promise<number> {
  const log = (line: string): void => {
    try { options.stderr.write(`lether-acp: ${redactSecrets(line)}\n`); } catch { /* stderr gone: nothing to tell */ }
  };
  // Lether and its dependencies must never print to the protocol stream.
  const restore = options.stdout === process.stdout ? guardConsole(options.stderr) : () => undefined;

  const resolveModel = (name: string): ModelChoice | undefined => options.resolveModel?.(name) ?? providerModel(name, options.env, options.maxOutputTokens);
  const models = modelCatalogue(options.env, options.model, options.resolveModel, options.maxOutputTokens);
  const sessions = new Map<string, AcpSession>();
  let capabilities: acp.ClientCapabilities = {};
  let closing = false;

  const find = (id: string): AcpSession => {
    const session = sessions.get(id);
    if (!session) throw acp.RequestError.sessionNotFound(id);
    return session;
  };

  /** Requests fail with a JSON-RPC error that carries no secret; a protocol error passes through. */
  const guarded = <T>(what: string, work: () => Promise<T>): Promise<T> => work().catch((cause: unknown) => {
    if (cause instanceof acp.RequestError) throw cause;
    const message = redactSecrets(cause instanceof Error ? cause.message : String(cause));
    log(`${what}: ${message}`);
    throw acp.RequestError.internalError(undefined, message.length > 500 ? `${message.slice(0, 499)}…` : message);
  });

  const open = async (client: acp.AgentContext, root: string, session: string, mcpServers: ReadonlyArray<acp.McpServer>): Promise<AcpSession> => {
    if (closing) throw acp.RequestError.invalidRequest(undefined, "The agent is shutting down.");
    const { stateDir, ...assembleRest } = options.assemble ?? {};
    const context: SessionContext = {
      client, capabilities, env: options.env, models, resolveModel, log,
      ...(options.home ? { home: options.home } : {}),
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      ...(options.maxOutputTokens !== undefined ? { outputLimit: options.maxOutputTokens } : {}),
      ...(options.vision !== undefined ? { vision: options.vision } : {}),
      // One state directory per checkout, as Lether's default is: its private git index and code index belong to one repository.
      assemble: { ...assembleRest, ...(stateDir ? { stateDir: join(stateDir, hashContent(canonicalRoot(root))) } : {}) },
    };
    const opened = await AcpSession.open(context, { root, session, mcpServers });
    if (closing) {
      await opened.close();
      throw acp.RequestError.invalidRequest(undefined, "The agent is shutting down.");
    }
    sessions.set(opened.id, opened);
    return opened;
  };

  /** Notifications for a session go out after the response that gave the client its id. */
  const later = (session: AcpSession): void => {
    setImmediate(() => session.goLive());
  };

  const existing = (id: string): void => {
    if (!SESSION_ID.test(id)) throw acp.RequestError.invalidParams({ sessionId: id }, "Not a Lether session id.");
    if (sessions.has(id)) throw acp.RequestError.invalidParams({ sessionId: id }, `Session ${id} is already open on this connection.`);
  };

  const app = acp.agent({ name: "lether" })
    .onRequest(acp.methods.agent.initialize, ({ params }) => {
      capabilities = params.clientCapabilities ?? {};
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          // Lether's run takes text: no images or audio. Embedded resources become prompt context.
          promptCapabilities: { image: false, audio: false, embeddedContext: true },
          // Lether's MCP client speaks stdio and streamable HTTP, not SSE.
          mcpCapabilities: { http: true, sse: false },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
        // Model keys come from the environment; there is no login.
        authMethods: [],
        agentInfo: { name: "lether", title: "Lether", version: VERSION },
      };
    })
    .onRequest(acp.methods.agent.session.new, ({ params, client }) => guarded("session/new", async () => {
      const root = sessionRoot(params.cwd, isDirectory);
      const session = await open(client, root, "new", params.mcpServers);
      later(session);
      return { sessionId: session.id, modes: session.modeState(), configOptions: session.configOptions() };
    }))
    .onRequest(acp.methods.agent.session.load, ({ params, client }) => guarded("session/load", async () => {
      const root = sessionRoot(params.cwd, isDirectory);
      existing(params.sessionId);
      const session = await open(client, root, params.sessionId, params.mcpServers);
      session.goLive();
      // The whole conversation goes out before the response, as the protocol requires.
      await session.replay();
      return { modes: session.modeState(), configOptions: session.configOptions() };
    }))
    .onRequest(acp.methods.agent.session.resume, ({ params, client }) => guarded("session/resume", async () => {
      const root = sessionRoot(params.cwd, isDirectory);
      existing(params.sessionId);
      const session = await open(client, root, params.sessionId, params.mcpServers ?? []);
      later(session);
      return { modes: session.modeState(), configOptions: session.configOptions() };
    }))
    .onRequest(acp.methods.agent.session.list, ({ params }) => guarded("session/list", async () => {
      const root = params.cwd ? sessionRoot(params.cwd, isDirectory) : options.cwd;
      const found = listSessions({ root, ...(options.home ? { home: options.home } : {}) });
      return {
        sessions: found.map((entry) => ({
          sessionId: entry.id, cwd: entry.root, updatedAt: entry.updatedAt,
          ...(entry.title ? { title: entry.title } : {}),
        })),
      };
    }))
    .onRequest(acp.methods.agent.session.close, ({ params }) => guarded("session/close", async () => {
      const session = sessions.get(params.sessionId);
      if (session) {
        sessions.delete(params.sessionId);
        await session.close();
      }
      return {};
    }))
    .onRequest(acp.methods.agent.session.setMode, ({ params }) => guarded("session/set_mode", async () => {
      find(params.sessionId).setMode(params.modeId);
      return {};
    }))
    .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) => guarded("session/set_config_option", async () => {
      const session = find(params.sessionId);
      return { configOptions: session.setConfigOption(params.configId, params.value) };
    }))
    .onRequest(acp.methods.agent.session.prompt, ({ params }) => guarded("session/prompt", () => find(params.sessionId).prompt(params)))
    .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
      sessions.get(params.sessionId)?.cancel();
    });

  const input = Readable.toWeb(options.stdin as Readable) as ReadableStream<Uint8Array>;
  const output = Writable.toWeb(options.stdout as Writable) as WritableStream<Uint8Array>;
  const connection = app.connect(acp.ndJsonStream(output, input));
  try {
    await connection.closed;
  } finally {
    closing = true;
    const open = [...sessions.values()];
    sessions.clear();
    const results = await Promise.allSettled(open.map((session) => session.close("The editor closed the connection.")));
    for (const result of results) if (result.status === "rejected") log(`closing a session: ${String(result.reason)}`);
    restore();
  }
  return 0;
}

/** Send console output to stderr while the protocol owns stdout. Returns the undo. */
function guardConsole(stderr: NodeJS.WritableStream): () => void {
  const saved = { log: console.log, info: console.info, debug: console.debug, warn: console.warn };
  const toStderr = (...args: unknown[]): void => {
    try { stderr.write(`${args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" ")}\n`); } catch { /* nowhere to write */ }
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  console.warn = toStderr;
  return () => Object.assign(console, saved);
}
