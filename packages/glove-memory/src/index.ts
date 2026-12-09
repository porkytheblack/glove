// Top-level barrel — re-exports the headline surfaces. Most consumers will
// import directly from the subpath exports (`glove-memory/core`,
// `glove-memory/entity`, `glove-memory/episodic`, `glove-memory/resources`,
// `glove-memory/context`, ...) for tighter dependencies, but this barrel
// keeps the simple `import { ... } from "glove-memory"` form working too.

export * from "./core";
export * from "./entity";
export * from "./episodic";
export * from "./resources";
export * from "./context";
export * from "./forms";

// Tool factories and builder helpers
export {
  // Entity
  buildEntityReaderTools,
  buildEntityCuratorTools,
  buildFindNodesTool,
  buildGetNodeTool,
  buildQueryTool,
  buildAddNodeTool,
  buildUpdateNodeTool,
  buildConnectTool,
  buildDisconnectTool,
  buildMergeNodesTool,
  renderEntitySchemaSection,
  useMemoryReader,
  useMemoryCurator,
  // Episodic
  buildEpisodicReaderTools,
  buildEpisodicCuratorTools,
  buildEpisodicFindTool,
  buildEpisodicTimelineTool,
  buildEpisodicSearchTool,
  buildEpisodicRecordTool,
  buildEpisodicUpdateTool,
  buildEpisodicDeleteTool,
  renderEpisodeKindsSection,
  useEpisodicReader,
  useEpisodicCurator,
  // Resources
  buildResourcesReaderTools,
  buildResourcesCuratorTools,
  buildResourcesLsTool,
  buildResourcesReadTool,
  buildResourcesStatTool,
  buildResourcesGrepTool,
  buildResourcesGlobTool,
  buildResourcesSearchTool,
  buildResourcesLinksForTool,
  buildResourcesWriteTool,
  buildResourcesEditTool,
  buildResourcesMkdirTool,
  buildResourcesMoveTool,
  buildResourcesRemoveTool,
  buildResourcesSetMetadataTool,
  renderResourceRootsSection,
  renderResourceAccessSection,
  renderResourceGuidance,
  useResourcesReader,
  useResourcesCurator,
  // Context
  buildContextGetTool,
  buildContextSetTool,
  buildContextUpdateTool,
  buildContextUnsetTool,
  buildContextTools,
  useContext,
  // Forms
  buildFormListTool,
  buildFormStartTool,
  buildFormStatusTool,
  buildFormInspectTool,
  buildFormFillTool,
  buildFormReviseTool,
  buildFormAbandonTool,
  buildFormHistoryTool,
  buildFormRunnerTools,
  buildFormReaderTools,
  useFormRunner,
  useFormReader,
  // Tool allowlisting
  selectTools,
  selectFoldArgs,
  groupFoldArgs,
} from "./tools";
export type {
  ToolSelection,
  MemoryToolOptions,
  FoldTarget,
  ContextEnableTarget,
  UseContextOptions,
  MemoryContextDelivery,
  FormEnableTarget,
  UseFormRunnerConfig,
  FormReaderOptions,
} from "./tools";

// Layered memory — several adapters per subsystem presented to the agent as one
export {
  layerEntity,
  layerEpisodic,
  layerResources,
  layerContext,
  resolveLayers,
} from "./layered";
export type {
  LayerAccess,
  MemoryLayer,
  ResolvedLayers,
  EntityLayer,
  EpisodicLayer,
  ResourceLayer,
  ContextLayer,
  LayeredEntityAdapter,
  LayeredEpisodicAdapter,
  LayeredResourceFsAdapter,
  LayeredContextAdapter,
} from "./layered";

// Reference in-memory adapters
export {
  InMemoryEntityAdapter,
  InMemoryEpisodicAdapter,
  InMemoryResourcesAdapter,
  InMemoryContextAdapter,
  InMemoryFormAdapter,
} from "./in-memory";

export * from "./goals";
export * from "./tools/goals";
export { InMemoryGoalAdapter } from "./in-memory/goals";
