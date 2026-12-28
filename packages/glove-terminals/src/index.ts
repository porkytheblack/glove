// Terminals: screens an agent describes as plain data, and people answer.
//
// The first half is for the process an agent runs in. The second half has no
// storage and nothing of Node in it, so a client imports the same functions,
// and a tap means the same on a phone and on the server.

// ─── An agent's terminals ─────────────────────────────────────────────────────

export {
  equipAgent, mountTerminals,
  type EquipOptions, type MountTerminalsConfig, type MountedTerminals, type TerminalToolOptions,
} from "./mount";
export { buttonCalls, type ButtonCalls } from "./buttons";
export type { TerminalSpeaker } from "./tools";
export { terminalGuide, type TerminalGuideOptions } from "./guide";
export { terminalReplyReader, type TerminalReplyReaderOptions } from "./reply";

export {
  createTerminals, isUnknownTerminal, UnknownTerminalError,
  type AgentTerminals, type SpokenAnswer, type SpokenAnswerOptions, type SpokenAnswerResult, type TerminalBackend,
} from "./terminals";
export type {
  ActionResult, StoredFile, TerminalActions, TerminalCaches, TerminalFiles, TerminalIcons, TerminalOpened, TerminalsConfig, TypedSecret,
} from "./host";
export { matches, MemoryTemplateStore, MemoryTerminalStore, type TerminalFilter, type TerminalStore } from "./store";
export { agentOf, agentsWithWork } from "./agents";
export { idOf, sameToken } from "./tokens";
export type { CacheDesign } from "./needs";
export { answerNote, personLine, titleOf } from "./note";

// ─── The protocol ─────────────────────────────────────────────────────────────

export { describeProblems, TERMINAL_VERSION } from "./document";
export type {
  Data, DataFields, TerminalAction, TerminalBackground, TerminalButton, TerminalCondition, TerminalDocument, TerminalDraft, TerminalFact,
  TerminalFile, TerminalImage, TerminalInput, TerminalInputKind, TerminalItem, TerminalLayer, TerminalLayerKind, TerminalLayout, TerminalList,
  TerminalMode, TerminalOperation, TerminalOption, TerminalPanel, TerminalProblem, TerminalRows, TerminalTab,
} from "./document";
export { hasWork, OBJECT_TYPE, personOf } from "./terminal";
export type {
  ActionCall, ActOutcome, ActReply, ActRequest, AnswerAction, AnswerVia, InputProblem, RecordedAnswer, StoredTerminal, TerminalAccess,
  TerminalAct, TerminalAnswer, TerminalChange, TerminalClaim, TerminalObject, TerminalPerson, TerminalRaised, TerminalReader,
  TerminalRequestRecord, TerminalStatus,
} from "./terminal";

// Reading, checking and changing a description
export { readDraft, type ReadDraft, type TerminalSource } from "./read";
export { checkDocument, DOCUMENT_BYTES, type CacheNames, type CheckedDocument, type DocumentHost } from "./check";
export { applyChange, setInState } from "./change";
export {
  fillTemplate, readTemplate,
  type FilledTemplate, type JsonSchema, type ReadTemplate, type TemplateStore, type TerminalTemplate,
} from "./template";
export { DEFAULT_EXPIRY, expiryTime } from "./expiry";

// Markers in a reply, and drawing one that isn't finished
export { MarkerScanner, type MarkerState, type MarkerStep, type WrittenTerminal } from "./markers";
export { drawDraft, type DraftOptions } from "./draft";

// Holes, conditions, operations and answers
export { readActRequest } from "./act";
export { fillAll, fillData, fillText, fillValue, fillWrite, holds, holesIn, readPath, writeOut, type Scope } from "./path";
export { closeLayer, firstStack, openLayer, runOperations, type Effects, type Screen } from "./operations";
export { isBlank, readValue, type ReadValue } from "./values";
export { decides, itemScope, itemsOf, panelsOf, presentCard, presentTerminal, scopeOf } from "./present";
export type { DescribeAction, ListedItem, ObjectOptions, PresentOptions } from "./present";
