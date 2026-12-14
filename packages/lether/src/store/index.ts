/**
 * Persistence: conversation stores and sessions that outlive the process.
 *
 * Importing this module does not load `node:sqlite`; opening a database does.
 */
export {
  LetherDatabase, SessionLockedError, canonicalRoot, databaseFile, gitCommonDir, openProjectDatabase, projectDir, projectId,
  type LockRow, type ProjectLocation, type SessionLock, type SessionRow,
} from "./database.js";
export { LetherStore, type LetherStoreOptions } from "./lether-store.js";
export { ContextMeter, estimateTokens, promptTokens, type CacheAccounting, type PressureState } from "./pressure.js";
export { isUserRequest, persistenceExtension, titleFrom, type PersistenceExtension, type PersistenceOptions, type SaveStats } from "./persistence.js";
export {
  listSessions, newSessionId, openSession, recoverInterrupted, unansweredCalls,
  type Interruption, type OpenSessionOptions, type OpenedSession, type SessionSummary,
} from "./open.js";
