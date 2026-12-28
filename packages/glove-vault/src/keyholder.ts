// For the owner's own devices: a phone's web view, a browser page, a small
// program on their computer. It uses WebCrypto and nothing else, so it runs
// anywhere, and it is the only part that ever sees what the person typed.

export {
  createDeviceKey, createVaultKeys, sealSave, unlockVault,
  type DeviceCard, type DeviceKey, type DeviceMemory, type KeyholderOptions, type ReleaseReview, type SaveValues, type UnlockedVault, type VaultSecret, type WayIn,
} from "./unlock.js";
export { describeDestination } from "./destinations.js";
export { newRecoveryCode, pairingCode, readRecoveryCode, type PairedKeys } from "./recovery.js";
export type { TrustedKeys } from "./trust.js";
export { newSigningKey, type SigningAlgorithm } from "./signing-items.js";
export { readTotpSeed, totpCode, type TotpHash, type TotpSeed } from "./totp.js";
export { isVaultError, VaultError, type VaultProblem } from "./errors.js";
export type { SiteRules } from "./sites.js";
export type * from "./protocol.js";
export type { Sealed, SealedToKey } from "./seal.js";
