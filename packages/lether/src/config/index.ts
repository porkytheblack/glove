export {
  MODEL_ROLES, describeSettings, loadSettings, mapClaudeMode, settingsFiles, validateHookConfig,
  type HookConfig, type HookHandlerConfig, type HookMatcherGroup, type HookSource, type LetherSettings, type LoadSettingsOptions,
  type LoadedSettings, type ModelRole, type SettingOrigin, type SettingsFileStatus, type SettingsInput, type SettingsLevel,
} from "./settings.js";
export {
  HOOK_EVENTS, HOOK_LEVELS, claudePayload, defineHooks, listHookModules, registerHookModules, registerHooks,
  type HookLevel, type HookModuleFile, type ModuleHookEntry, type ModuleHooks, type RegisterHooksOptions, type Registered,
} from "./hooks.js";
export {
  TrustStore, describeTrust, projectSurface,
  type TrustExtras, type TrustItem, type TrustItemKind, type TrustState, type TrustStatus,
} from "./trust.js";
export {
  INSTRUCTION_NAMES, NestedInstructions, displayPath, findNestedInstructionDirs, loadDirectoryInstructions, loadInstructions, onlyPointsAt,
  type InstructionFile, type LoadedInstructions,
} from "./instructions.js";
export { appendLocalRule, type AppendRuleOptions, type AppendRuleResult, type RuleList } from "./local.js";
export { resolveProject, type ExtraHooks, type ProjectOptions, type ResolveProjectOptions, type ResolvedProject } from "./project.js";
