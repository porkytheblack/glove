/**
 * The prompt's text editor as pure functions over `{ text, cursor }`, so key
 * handling is tested without a terminal. The cursor is an index into the
 * string's UTF-16 code units, kept on code point boundaries.
 */

export interface EditorState {
  text: string;
  cursor: number;
}

export const emptyEditor: EditorState = { text: "", cursor: 0 };

export function editorOf(text: string): EditorState {
  return { text, cursor: text.length };
}

export function insert(state: EditorState, value: string): EditorState {
  // Pasted text arrives with \r or \r\n line ends.
  const clean = value.replace(/\r\n?/g, "\n");
  return { text: state.text.slice(0, state.cursor) + clean + state.text.slice(state.cursor), cursor: state.cursor + clean.length };
}

function prevBoundary(text: string, at: number): number {
  if (at <= 0) return 0;
  const code = text.charCodeAt(at - 1);
  return code >= 0xdc00 && code <= 0xdfff && at >= 2 ? at - 2 : at - 1;
}

function nextBoundary(text: string, at: number): number {
  if (at >= text.length) return text.length;
  const code = text.charCodeAt(at);
  return code >= 0xd800 && code <= 0xdbff && at + 2 <= text.length ? at + 2 : at + 1;
}

export function backspace(state: EditorState): EditorState {
  if (state.cursor === 0) return state;
  const from = prevBoundary(state.text, state.cursor);
  return { text: state.text.slice(0, from) + state.text.slice(state.cursor), cursor: from };
}

export function deleteForward(state: EditorState): EditorState {
  if (state.cursor >= state.text.length) return state;
  const to = nextBoundary(state.text, state.cursor);
  return { text: state.text.slice(0, state.cursor) + state.text.slice(to), cursor: state.cursor };
}

export function left(state: EditorState): EditorState {
  return { ...state, cursor: prevBoundary(state.text, state.cursor) };
}

export function right(state: EditorState): EditorState {
  return { ...state, cursor: nextBoundary(state.text, state.cursor) };
}

function lineStart(text: string, at: number): number {
  return text.lastIndexOf("\n", at - 1) + 1;
}

function lineEnd(text: string, at: number): number {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

export function home(state: EditorState): EditorState {
  return { ...state, cursor: lineStart(state.text, state.cursor) };
}

export function end(state: EditorState): EditorState {
  return { ...state, cursor: lineEnd(state.text, state.cursor) };
}

/** Delete from the start of the line to the cursor. */
export function killToStart(state: EditorState): EditorState {
  const start = lineStart(state.text, state.cursor);
  if (start === state.cursor && start > 0) return backspace(state);
  return { text: state.text.slice(0, start) + state.text.slice(state.cursor), cursor: start };
}

/** Delete the word before the cursor. */
export function killWord(state: EditorState): EditorState {
  let at = state.cursor;
  while (at > 0 && /\s/.test(state.text[at - 1]!)) at--;
  while (at > 0 && !/\s/.test(state.text[at - 1]!)) at--;
  return { text: state.text.slice(0, at) + state.text.slice(state.cursor), cursor: at };
}

/** Move up a line; undefined when the cursor is on the first line (the caller then walks history). */
export function up(state: EditorState): EditorState | undefined {
  const start = lineStart(state.text, state.cursor);
  if (start === 0) return undefined;
  const column = state.cursor - start;
  const prevStart = lineStart(state.text, start - 1);
  return { ...state, cursor: Math.min(prevStart + column, start - 1) };
}

/** Move down a line; undefined when the cursor is on the last line. */
export function down(state: EditorState): EditorState | undefined {
  const endAt = lineEnd(state.text, state.cursor);
  if (endAt >= state.text.length) return undefined;
  const column = state.cursor - lineStart(state.text, state.cursor);
  const nextStart = endAt + 1;
  return { ...state, cursor: Math.min(nextStart + column, lineEnd(state.text, nextStart)) };
}

/** The text split into lines, with the cursor's line and column, for drawing. */
export function layout(state: EditorState): { lines: string[]; row: number; column: number } {
  const lines = state.text.split("\n");
  const before = state.text.slice(0, state.cursor).split("\n");
  return { lines, row: before.length - 1, column: before[before.length - 1]!.length };
}

/** Prompt history: up and down walk it, keeping the unsent draft. */
export interface History {
  items: string[];
  /** Index into `items` while walking; undefined at the draft. */
  at?: number;
  draft?: string;
}

export const MAX_HISTORY = 200;

export function remember(history: History, text: string): History {
  const items = history.items[history.items.length - 1] === text ? history.items : [...history.items, text].slice(-MAX_HISTORY);
  return { items };
}

export function historyUp(history: History, current: string): { history: History; text: string } | undefined {
  if (!history.items.length) return undefined;
  const at = history.at === undefined ? history.items.length - 1 : history.at - 1;
  if (at < 0) return undefined;
  return { history: { ...history, at, draft: history.at === undefined ? current : history.draft }, text: history.items[at]! };
}

export function historyDown(history: History): { history: History; text: string } | undefined {
  if (history.at === undefined) return undefined;
  const at = history.at + 1;
  if (at >= history.items.length) return { history: { items: history.items }, text: history.draft ?? "" };
  return { history: { ...history, at }, text: history.items[at]! };
}
