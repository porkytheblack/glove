// A terminal described as plain data. With `tabs` it is a card, with `layers`
// it fills the screen. Nothing in it is code.

/** The version of the protocol these types follow. */
export const TERMINAL_VERSION = 1;

/** Any JSON data. */
export type Data = unknown;
export type DataFields = Record<string, Data>;

export type TerminalMode = "single" | "multi";
export type TerminalLayout = "tabs" | "carousel" | "compare";

export interface TerminalDocument {
  /** The question in a few words. */
  title: string;
  prompt?: string;
  /** `single`: the first answer settles it. `multi`: every tab needs its own. */
  mode?: TerminalMode;
  layout?: TerminalLayout;
  tabs?: TerminalTab[];
  /** How long it stays open: `90m`, `12h`, `3d`, or a moment. */
  expires?: string;
  lang?: string;
  /** Live records, by the name the document uses for them. */
  rows?: Record<string, TerminalRows>;
  version?: number;

  // Full screen
  state?: DataFields;
  background?: TerminalBackground;
  layers?: TerminalLayer[];
  /** The layers open at first, lowest first. */
  stack?: string[];
  door?: { line?: string; icon?: string; open?: string };
}

/** The result of a query a cache has saved. */
export interface TerminalRows {
  cache: string;
  query: string;
  args?: DataFields;
}

/** What a tab and a layer have in common. */
export interface TerminalPanel {
  id: string;
  icon?: string;
  headline?: { value?: string; caption?: string; kind?: "price" | "time"; tone?: string };
  summary?: string;
  /** Markdown. */
  content?: string;
  facts?: TerminalFact[];
  images?: TerminalImage[];
  files?: TerminalFile[];
  list?: TerminalList;
  source?: { url?: string; name?: string; read_at?: string };
  inputs?: TerminalInput[];
  buttons?: TerminalButton[];
  tone?: string;
  when?: TerminalCondition;
}

export interface TerminalTab extends TerminalPanel {
  label: string;
}

export type TerminalLayerKind = "rail" | "sheet" | "detail" | "form" | "confirm";

export interface TerminalLayer extends TerminalPanel {
  kind?: TerminalLayerKind;
  title?: string;
  /** The state key an item's id is written to when it is tapped. */
  selected?: string;
}

export interface TerminalFact {
  name?: string;
  value?: string;
  kind?: "price" | "time" | "link";
  icon?: string;
  tone?: string;
  when?: TerminalCondition;
}

/** An `https` address, or a stored file. */
export interface TerminalImage {
  url?: string;
  file?: string;
  alt?: string;
  when?: TerminalCondition;
}

export interface TerminalFile {
  file: string;
  name?: string;
  /** Where to open it. The host adds it for a reader. */
  url?: string;
}

export type TerminalInputKind = "text" | "number" | "email" | "phone" | "date" | "choice" | "file" | "location" | "secret";

export interface TerminalInput {
  id: string;
  kind: TerminalInputKind;
  label: string;
  required?: boolean;
  /** Fills it in beforehand. It has the type of the answer. */
  initial?: Data;
  placeholder?: string;
  multiline?: boolean;
  multiple?: boolean;
  options?: TerminalOption[];
  display?: "list" | "menu";
  accept?: string[];
  precision?: "approximate" | "exact";
  /** On a full screen: the state key it is tied to. Its own id when left out. */
  bind?: string;
  icon?: string;
  when?: TerminalCondition;
}

export interface TerminalOption {
  id: string;
  label: string;
  detail?: string;
  icon?: string;
}

export interface TerminalButton {
  id: string;
  label: string;
  style?: "primary" | "danger";
  /** What the agent wants back. */
  value?: Data;
  /** Words for a second tap. The first shows them, the second acts. */
  confirm?: string;
  /** The agent is told, and no line is left in the chat. */
  quiet?: boolean;
  /** It can be pressed with nothing filled in. */
  skip_inputs?: boolean;
  /** One tool call the host makes with the answer. */
  action?: TerminalAction;
  on_tap?: TerminalOperation[];
  icon?: string;
  tone?: string;
  when?: TerminalCondition;

  // Added by the host for a reader, and ignored in a document.
  /** The host's own sentence for what the action will do. */
  does?: string;
  unavailable?: string;
  needs_sign_in?: boolean;
}

export interface TerminalAction {
  tool: string;
  input?: DataFields;
  account?: string;
}

/** Things to go through. `title` and the others are how one item is drawn. */
export interface TerminalList {
  items?: TerminalItem[];
  /** The `rows` or `state` key that holds the items. */
  from?: string;
  title?: string;
  detail?: string;
  value?: string;
  badge?: string;
  image?: string;
  icon?: string;
  facts?: TerminalFact[];
  /** A heading. Neighbours with the same one are grouped under it. */
  section?: string;
  buttons?: TerminalButton[];
  on_tap?: TerminalOperation[];
  when?: TerminalCondition;
}

export interface TerminalItem extends DataFields {
  id?: string | number;
}

export interface TerminalBackground {
  /** `map`, `photo`, `plain`, or an application's own under a prefix: `acme:floor-plan`. */
  type: string;
  props?: DataFields;
  /** From a role of the background to the key it reads or writes. */
  bind?: Record<string, string>;
  /** From an event of the background to operations. */
  on?: Record<string, TerminalOperation[]>;
}

export type TerminalOperation =
  | { op: "set"; key: string; value?: Data }
  | { op: "toggle"; key: string; value?: Data }
  | { op: "push"; layer: string }
  | { op: "pop"; layer?: string }
  | { op: "emit"; event: string; payload?: Data }
  | { op: "write"; cache: string; write: DataFields[] }
  | { op: "decide" };

export type TerminalCondition =
  | { exists: string }
  | { equals: { path: string; value?: Data } }
  | { in: { path: string; values: Data[] } }
  | { not: TerminalCondition }
  | { all: TerminalCondition[] }
  | { any: TerminalCondition[] };

/**
 * A document, or part of one, as its author wrote it: a new terminal, or the
 * parts that differ of one that is open. `null` takes a field away, and
 * `remove: true` an entry.
 */
export type TerminalDraft = DataFields;

/** Something about a description, and where in it. */
export interface TerminalProblem {
  /** The place, such as `tabs[1].buttons[0].label`. Empty for the document as a whole. */
  readonly at: string;
  readonly problem: string;
  readonly line?: number;
}

/** A list of problems as text for the agent, one to a line. */
export function describeProblems(problems: ReadonlyArray<TerminalProblem>): string {
  return problems.map(({ at, problem, line }) => {
    const place = [at, line === undefined ? "" : `line ${line}`].filter(Boolean).join(", ");
    return `- ${place ? `${place}: ` : ""}${problem}`;
  }).join("\n");
}
