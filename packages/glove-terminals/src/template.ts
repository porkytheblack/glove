// Terminals designed in advance: called by name, filled with data.

import { z } from "zod";
import { merge } from "./change";
import type { Data, DataFields, TerminalDraft, TerminalProblem } from "./document";
import { isFields } from "./objects";
import { fillAll, holesIn, isPath } from "./path";
import { readDraft } from "./read";
import { SourceError, plainObject, readSource, type SourceFormat, type SourceNode } from "./source/index";

/** A JSON Schema, as plain data. */
export type JsonSchema = Readonly<Record<string, unknown>>;

export interface TerminalTemplate {
  /** What the agent calls it by, such as `invoice`. Its tool is `glove_terminal_invoice`. */
  readonly template: string;
  readonly about?: string;
  /** What it is filled with: a JSON Schema of an object. */
  readonly data?: JsonSchema;
  /** The document, with `$data` holes. As a function, it gets the data and returns a document. */
  readonly document: DataFields | ((data: DataFields) => DataFields);
}

/** Where templates an agent saves are kept. */
export interface TemplateStore {
  list(agent: string): Promise<ReadonlyArray<TerminalTemplate>>;
  put(agent: string, template: TerminalTemplate): Promise<void>;
  remove(agent: string, name: string): Promise<boolean>;
}

const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
/** Names of the tools every agent with terminals has. */
const TAKEN = new Set(["open", "update", "check", "answer", "save", "icons"]);

export type ReadTemplate = { readonly template: TerminalTemplate } | { readonly problems: ReadonlyArray<TerminalProblem> };

/** Read a template from text, or check one that is data already. */
export function readTemplate(source: { readonly text: string; readonly format?: SourceFormat } | TerminalTemplate): ReadTemplate {
  let given: Data;
  try {
    given = "text" in source ? readSource(source.text, source.format).data() : source;
  } catch (error) {
    if (error instanceof SourceError) return { problems: [{ at: "", problem: error.message }] };
    throw error;
  }
  const problems: TerminalProblem[] = [];
  const { template, about, data, document } = isFields(given) ? given : {} as DataFields;
  if (typeof template !== "string" || !NAME.test(template)) problems.push({ at: "template", problem: "A template needs a name of lower-case letters, digits, - and _, up to 40 of them." });
  else if (TAKEN.has(template)) problems.push({ at: "template", problem: `"${template}" is the name of a tool already.` });
  if (about !== undefined && typeof about !== "string") problems.push({ at: "about", problem: "This holds text." });
  if (data !== undefined) {
    const problem = schemaProblem(data);
    if (problem) problems.push({ at: "data", problem });
  }
  if (typeof document !== "function") {
    if (!isFields(document)) problems.push({ at: "document", problem: "A template holds the document it makes." });
    else problems.push(...readDraft({ document }).problems.map((one) => ({ ...one, at: one.at ? `document.${one.at}` : "document" })));
  }
  return problems.length ? { problems } : { template: given as unknown as TerminalTemplate };
}

function schemaProblem(schema: Data): string | undefined {
  if (!isFields(schema)) return "This holds a JSON Schema.";
  if (schema.type !== undefined && schema.type !== "object") return "A template is filled with named fields, so its schema describes an object.";
  try {
    reader(schema);
    return undefined;
  } catch (error) {
    return `This JSON Schema can't be used: ${error instanceof Error ? error.message : String(error)}.`;
  }
}

const readers = new WeakMap<object, z.ZodType>();
function reader(schema: JsonSchema): z.ZodType {
  let known = readers.get(schema);
  if (!known) readers.set(schema, known = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]));
  return known;
}

export type FilledTemplate =
  | { readonly draft: TerminalDraft; readonly data: DataFields; readonly leftOut: ReadonlyArray<TerminalProblem> }
  | { readonly problems: ReadonlyArray<TerminalProblem> };

/** The draft a template makes of some data. The data itself stays apart from it, under `$data`. */
export function fillTemplate(template: TerminalTemplate, given: SourceNode | undefined): FilledTemplate {
  const schema = template.data ?? {};
  let data: Data;
  try {
    data = given && !given.nothing ? bySchema(given, { type: "object", ...schema }) : {};
  } catch (error) {
    if (error instanceof SourceError) return { problems: [{ at: "data", problem: error.message }] };
    throw error;
  }
  if (!isFields(data)) return { problems: [{ at: "data", problem: "A template is filled with named fields." }] };
  const read = reader(schema).safeParse(data);
  if (!read.success) {
    return { problems: read.error.issues.map((issue) => ({ at: ["data", ...issue.path.map(String)].join("."), problem: `${issue.message}.` })) };
  }
  const checked = read.data as DataFields;
  const source = typeof template.document === "function" ? template.document(byReference(checked, "$data") as DataFields) : template.document;
  const { draft, problems, leftOut } = readDraft({ document: source });
  return problems.length ? { problems } : { draft: started(draft, checked), data: checked, leftOut };
}

/** The draft with the first values of its state. They can come from the data, as the places of a map do, and are put in once, because the state changes from then on. */
function started(draft: TerminalDraft, data: DataFields): TerminalDraft {
  const { state, ...rest } = merge({}, draft);
  return isFields(state) ? { ...rest, state: fillAll(state, { $data: data }) } : rest;
}

/** The same for data that is still being written, without checking it. Undefined when that isn't enough for the template. */
export function fillUnfinished(template: TerminalTemplate, given: SourceNode | undefined): { readonly draft: TerminalDraft; readonly data: DataFields } | undefined {
  try {
    const data = given ? bySchema(given, { type: "object", ...template.data }) : {};
    if (!isFields(data)) return undefined;
    const source = typeof template.document === "function" ? template.document(byReference(data, "$data") as DataFields) : template.document;
    return { draft: started(readDraft({ document: source }).draft, data), data };
  } catch {
    // Code that makes a document may count on data that hasn't come yet.
    return undefined;
  }
}

/** Read free data where a schema says what each field holds: `total: 4.50` is the text 4.50 when it asks for text. */
function bySchema(node: SourceNode, schema: Data): Data {
  if (!isFields(schema)) return node.data();
  const types = new Set(Array.isArray(schema.type) ? schema.type : [schema.type]);
  if (node.nothing) return types.has("null") ? null : undefined;
  if (types.has("object") || isFields(schema.properties)) {
    const fields = node.fields();
    if (!fields) return node.data();
    const properties = isFields(schema.properties) ? schema.properties : {};
    return plainObject([...fields].flatMap(([name, field]) => {
      const value = bySchema(field, Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties);
      return value === undefined ? [] : [[name, value] as const];
    }));
  }
  if (types.has("array") || isFields(schema.items)) {
    const entries = node.entries();
    return entries ? entries.map((entry) => bySchema(entry, schema.items)) : node.data();
  }
  const text = node.text();
  if (text === undefined) return node.data();
  if (types.has("string")) return text.replace(/\n+$/, "");
  if (types.has("number") || types.has("integer")) return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
  if (types.has("boolean")) return text.trim() === "true" ? true : text.trim() === "false" ? false : text;
  return node.data();
}

/**
 * The data for a template that is code. What it is given ends up inside text
 * the code writes, where a hole in somebody's words would be read as one, so
 * such a text is passed as a hole that leads to it.
 */
function byReference(value: Data, path: string): Data {
  if (typeof value === "string") return holesIn(value).length && isPath(path) ? `{{${path}}}` : value;
  if (Array.isArray(value)) return value.map((entry, index) => byReference(entry, `${path}.${index}`));
  if (isFields(value)) return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, byReference(field, `${path}.${name}`)]));
  return value;
}
