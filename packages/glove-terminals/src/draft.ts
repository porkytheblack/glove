// Drawing a terminal while it is still being written.
//
// A draft is only for looking at. It is always a card, whatever it becomes,
// and holds just the parts that are complete.

import { applyChange, merge } from "./change";
import { checkDocument, type DocumentHost } from "./check";
import type { Data, DataFields, TerminalDocument, TerminalDraft, TerminalProblem } from "./document";
import { firstStack } from "./operations";
import { presentCard, type PresentOptions } from "./present";
import { readUnfinished } from "./read";
import { readPartialSource, type SourceFormat, type SourceNode } from "./source/index";
import { fillUnfinished, type TerminalTemplate } from "./template";
import { isFields } from "./objects";

export interface DraftOptions extends Pick<PresentOptions, "fileUrl" | "allowsPicture">, Pick<DocumentHost, "hasIcon"> {
  readonly templates?: ReadonlyArray<TerminalTemplate>;
}

/** Rounds of taking away what isn't complete. Each one takes away at least one part. */
const MOST_ROUNDS = 12;

/** What there is to see of a description so far. Undefined while that can't be told, and what was drawn before still holds. */
export function drawDraft(source: string, format: SourceFormat, options: DraftOptions = {}): TerminalDocument | undefined {
  const node = readPartialSource(source, format);
  const read = node && readUnfinished(node);
  const filled = read && fromTemplate(read, node, options.templates ?? []);
  if (!filled) return undefined;
  let draft = withoutCalls(filled.draft);
  const host: DocumentHost = { keepsFiles: true, keepsSecrets: true, hasData: true, ...options };
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const checked = checkDocument(draft, host);
    if (checked.ok) return card(checked.document, filled.data, options);
    const next = withoutProblems(draft, checked.problems);
    if (!next) break;
    draft = next;
  }
  // Not a tab yet, and perhaps not even a title.
  const { title, prompt } = draft;
  return { title: typeof title === "string" ? title : "", ...(typeof prompt === "string" ? { prompt } : {}) };
}

function card(document: TerminalDocument, data: DataFields, options: DraftOptions): TerminalDocument {
  const { state, ...rest } = document;
  const terminal = {
    id: "", token: "", agent: "", document: rest, data, status: "open" as const, revision: 0, told: 0, created_at: "", expires_at: "",
    ...(state ? { state } : {}), ...(rest.layers ? { stack: firstStack(rest.layers, rest.stack) } : {}),
    answers: [], changes: [], changes_from: 0, requests: {},
  };
  return presentCard(terminal, { access: "full" }, options);
}

function fromTemplate(draft: TerminalDraft, node: SourceNode, templates: ReadonlyArray<TerminalTemplate>): { draft: TerminalDraft; data: DataFields } | undefined {
  const { template: name, ...change } = draft;
  if (name === undefined) return { draft: merge({}, change), data: {} };
  const template = templates.find((one) => one.template === name);
  const filled = template && fillUnfinished(template, node.fields()?.get("data"));
  if (!filled) return undefined;
  const changed = applyChange(filled.draft, change);
  return { draft: "draft" in changed ? changed.draft : filled.draft, data: filled.data };
}

/** Nothing can be pressed yet, so what pressing would do isn't needed, and it may be half written. */
function withoutCalls(value: Data): TerminalDraft {
  const strip = (part: Data): Data => {
    if (Array.isArray(part)) return part.map(strip);
    if (!isFields(part)) return part;
    return Object.fromEntries(Object.entries(part).filter(([name]) => name !== "action").map(([name, field]) => [name, name === "state" ? field : strip(field)]));
  };
  return strip(value) as TerminalDraft;
}

/** Parts that something can do without. */
const OPTIONAL = new Set(["list", "when", "headline", "source", "background", "stack", "door", "on_tap", "rows"]);

/** The draft without the smallest parts that hold a problem. Undefined when nothing can be taken away. */
function withoutProblems(draft: TerminalDraft, problems: ReadonlyArray<TerminalProblem>): TerminalDraft | undefined {
  const gone = new Map<object, Set<string>>();
  for (const { at } of problems) {
    let part: Data = draft;
    let smallest: { of: object; name: string } | undefined;
    for (const [, name, index] of at.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
      if (!part || typeof part !== "object") break;
      const step = name ?? index!;
      if (index !== undefined || OPTIONAL.has(step)) smallest = { of: part, name: step };
      part = (part as Record<string, Data>)[step];
    }
    if (smallest) gone.set(smallest.of, (gone.get(smallest.of) ?? new Set()).add(smallest.name));
  }
  if (!gone.size) return undefined;
  const keep = (part: Data): Data => {
    if (!part || typeof part !== "object") return part;
    const names = gone.get(part);
    if (Array.isArray(part)) return part.filter((_, index) => !names?.has(String(index))).map(keep);
    return Object.fromEntries(Object.entries(part).filter(([name]) => !names?.has(name)).map(([name, field]) => [name, keep(field)]));
  };
  return keep(draft) as TerminalDraft;
}
