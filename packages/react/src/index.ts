// ─── Adapters (no React dependency — RSC-safe) ──────────────────────────────

export { MemoryStore } from "./adapters/memory-store";
export {
  createRemoteStore,
  type RemoteStoreActions,
} from "./adapters/remote-store";
export {
  createRemoteModel,
  type RemoteModelActions,
  type RemotePromptRequest,
  type RemotePromptResponse,
  type RemoteStreamEvent,
  type SerializedTool,
} from "./adapters/remote-model";
export { createEndpointModel } from "./adapters/endpoint-model";
export { parseSSEStream } from "./sse";

// ─── Types ───────────────────────────────────────────────────────────────────

export type {
  TimelineEntry,
  ToolEntry,
  TerminalEntry,
  GloveState,
  GloveStats,
  ToolConfig,
  CompactionConfig,
  SlotRenderProps,
  ToolResultRenderProps,
  ToolDisplay,
  TypedDisplay,
  Task,
  InboxItem,
  ContentPart,
  Slot,
  ToolResultData,
  ToolCallContext,
  ToolCallIdAdapter,
  ToolCallSeed,
  ToolSelectionContext,
  StoreAdapter,
  ModelAdapter,
  SubscriberAdapter,
  EnhancedSlot,
  SlotDisplayStrategy,
  RenderStrategy,
  MessageRenderProps,
  ToolStatusRenderProps,
  TerminalRenderProps,
  StreamingRenderProps,
  InputRenderProps,
  SlotContainerRenderProps,
  GloveHandle,
  IGloveRunnable,
} from "./types";

// ─── Client ─────────────────────────────────────────────────────────────────

export { GloveClient, type GloveClientConfig } from "./client";

// ─── Hooks (client-only) ────────────────────────────────────────────────────

export {
  useGlove,
  type UseGloveConfig,
  type UseGloveReturn,
} from "./hooks/use-glove";
export { GloveProvider, useGloveClient } from "./hooks/context";

// ─── Render ──────────────────────────────────────────────────────────────────

export {
  Render,
  type RenderProps,
  type VoiceRenderHandle,
  type TranscriptRenderProps,
  type VoiceStatusRenderProps,
} from "./render";

// ─── Helpers ─────────────────────────────────────────────────────────────────

export { defineTool } from "./define-tool";
export {
  generateSessionId,
  DEFAULT_SESSION_STORAGE_KEY,
  type PersistSessionSetting,
} from "./session";
