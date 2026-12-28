// Agents that use secrets without seeing them. This entry point is for the
// host: the process that runs the agent and keeps the vault. It has no Node
// in it. The executor is in `glove-vault/executor`, the file store in
// `glove-vault/file`, what the owner's devices need in
// `glove-vault/keyholder`, and the way between the two in `glove-vault/http`.

export { createVault, type OwnerAccess, type ReleaseFilter, type Vault, type VaultOptions, type WatchOptions } from "./vault.js";
export type { Decision } from "./calls.js";
export { mountVault, type MountedVault, type MountVaultOptions } from "./mount.js";
export { outcomeText, type Outcome } from "./outcomes.js";
export { markTool, vaultTool, type Accepts, type VaultTool } from "./tools.js";
export type { VaultToolContext, VaultToolHandler } from "./handler.js";
export { HTTP_TOOL, LIST_TOOL, SAVE_TOOL, SIGN_TOOL } from "./builtin.js";

export { MemoryVaultStore, type LogOptions, type NumberedEvent, type StateChange, type StoredCall, type StoredRelease, type VaultState, type VaultStore, type Waiting } from "./store.js";
export { vaultStoreChecks, type StoresUnderTest, type VaultStoreCheck } from "./store-checks.js";

export { isVaultError, sentenceFor, VaultError, type VaultProblem } from "./errors.js";
export { readArguments, writeReference, type FoundReference, type ReadArguments, type Reference } from "./references.js";
export { checkMarks, markSchema, type ArgumentPath, type Marks } from "./marks.js";
export { isKnownSharedSuffix, originOf, siteMatches, siteToSave, type SiteRules } from "./sites.js";
export { describeDestination } from "./destinations.js";
export { textToSign } from "./releases.js";

export type { Approval, ChannelEvent, ChannelReply, ChannelRequest, ChannelRequests, ExecutorChannel, OpenedCall, TrustNotes, VaultChannel } from "./messages.js";
export type * from "./protocol.js";
export type { Sealed, SealedToKey } from "./seal.js";
