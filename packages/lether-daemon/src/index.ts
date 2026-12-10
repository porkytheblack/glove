/** letherd as a library: the daemon, its client, and the Foundry bridge. */
export { startDaemon, VERSION, type Daemon, type DaemonOptions } from "./daemon.js";
export {
  DaemonRunningError, acquireLock, daemonFile, lockFile, processAlive, readDaemonFile, removeDaemonFile, writeDaemonFile,
  type DaemonInfo, type DaemonLock,
} from "./daemon-file.js";
export { allowedHostHeaders, bearer, isLoopbackHost, newToken, tokenMatches } from "./auth.js";
export {
  SessionError, SessionManager,
  type CreateSessionInput, type ModeChoice, type SessionInfo, type SessionManagerOptions, type TrustChoice, type TurnOutcome,
} from "./sessions.js";
export { cancelBody, createSessionBody, promptBody, respondBody } from "./api.js";
export {
  LetherdClient, LetherdError, connect,
  type CreateSessionRequest, type EventsOptions, type InteractionAnswer, type LetherdClientOptions, type PendingView,
} from "./client.js";
export { modelsFromSpecs, parseModelSpec, type ModelSpec } from "./models.js";
export { startFoundryBridge, type FoundryBridge, type FoundryBridgeOptions } from "./foundry/bridge.js";
export { DAEMON_HOME_ENV, instanceContextSchema, type LetherInstanceContext } from "./foundry/run.js";
export { ConversationFileStore } from "./foundry/conversation-store.js";
