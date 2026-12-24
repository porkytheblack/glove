export {
  agentsExtension, compatExtension, compatKindOf, projectToolsExtension, skillsExtension,
  type CompatExtension, type CompatOptions, type CompatState,
} from "./extension.js";
export {
  LetherSkillReader, SkillReadError, discoverSkills, pathSkillsBlock, readSkill, skillRoots,
  type DiscoverOptions, type SkillEntry, type SkillRoot, type SkillSet,
} from "./skills.js";
export {
  applyShellOutputs, discoverCommands, expandCommand, findCommand, readCommandFile, splitArguments, substituteArguments,
  type CommandEntry, type CommandExpansion, type CommandSet, type ExpandOptions, type ShellRequest,
} from "./commands.js";
export { loadAgentFiles, readAgentFile, type AgentFile, type AgentFileOptions, type AgentFileSet } from "./agents.js";
export {
  disablePlugin, enablePlugin, enabledPlugins, installFromMarketplace, installPlugin, listInstalledPlugins, parseMarketplace,
  pluginsDir, projectPluginChoices, readMarketplace, readPluginManifest, readPluginState, uninstallPlugin,
  type ClaudeHookGroup, type ClaudeHookHandler, type ClaudeHooksConfig, type ClaudeHooksFile, type InstallOptions,
  type InstalledPlugin, type Marketplace, type MarketplaceEntry, type MarketplaceSource, type McpServerConfig,
  type PluginManifest, type PluginState,
} from "./plugins.js";
export { normaliseHooks, pluginContributions, type ContributionOptions, type PluginContributions, type PluginHooks, type PluginMcpServer } from "./contributions.js";
export { doctorPlugins, renderPluginDoctor, type IgnoredPart, type PluginDoctorEntry, type PluginDoctorReport } from "./doctor.js";
export { loadProjectTools, type LoadProjectToolsOptions, type ProjectToolSet } from "./project-tools.js";
export { parseFrontmatter, type IgnoredKey, type Origin, type Scope, type Trust } from "./files.js";
