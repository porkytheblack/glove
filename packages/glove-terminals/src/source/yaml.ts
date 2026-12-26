import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument, type Node, type Scalar } from "yaml";
import { FieldsNode, ListNode, ScalarNode, SourceError, checkDepth, exactNumber, type SourceNode } from "./node";

/**
 * Reads YAML 1.2 with its core schema, so `no` and `6:30` are text. One
 * document, without anchors, aliases, tags or merge keys: they make a
 * description mean something other than what it shows.
 */
export function readYaml(text: string): SourceNode {
  const lines = new LineCounter();
  const document = parse(text, lines);
  const line = (offset: number | undefined) => offset === undefined ? undefined : lines.linePos(offset).line;
  const [error] = document.errors;
  if (error) throw new SourceError(explain(error.code, error.message), line(error.pos[0]));
  if (document.directives?.yaml.version !== "1.2") throw new SourceError("Only YAML 1.2 is read.", 1);
  return convert(document.contents as Node | null, line, 0);
}

function parse(text: string, lineCounter: LineCounter) {
  try {
    // At "silent" the library would also keep quiet about a second document.
    return parseDocument(text, { version: "1.2", schema: "core", merge: false, uniqueKeys: true, strict: true, prettyErrors: false, logLevel: "error", lineCounter });
  } catch (error) {
    // The library recurses into flow collections, and gives up on the stack rather than with an error of its own.
    if (error instanceof RangeError) throw new SourceError("Nested too deep to read.");
    throw error;
  }
}

function explain(code: string, message: string): string {
  if (code === "DUPLICATE_KEY") return "The same field is given twice.";
  if (code === "MULTIPLE_DOCS") return "Only one document can be read. Take out the line with ---.";
  return message;
}

function convert(node: Node | null | undefined, line: (offset: number | undefined) => number | undefined, depth: number): SourceNode {
  if (!node) return new ScalarNode("", null);
  const at = line(node.range?.[0]);
  checkDepth(depth, at);
  if (isAlias(node)) throw new SourceError(`Aliases are not read. Write out what *${node.source} stands for. Text that begins with * needs quotes.`, at);
  if ("anchor" in node && node.anchor) throw new SourceError(`Anchors are not read. Text that begins with & needs quotes.`, at);
  if (node.tag) throw new SourceError(`Tags are not read. Text that begins with ! needs quotes.`, at);
  if (isScalar(node)) return scalar(node, at);
  if (isSeq(node)) return new ListNode(node.items.map((item) => convert(item as Node, line, depth + 1)), at);
  if (isMap(node)) {
    const fields = new Map<string, SourceNode>();
    for (const pair of node.items) {
      const key = pair.key as Node | null;
      const keyLine = line(key?.range?.[0]) ?? at;
      if (!isScalar(key)) throw new SourceError(holeAsKey(key) ?? "A field's name has to be text.", keyLine);
      const name = convert(key, line, depth + 1).text() ?? "";
      if (name === "<<" && key.type === "PLAIN") throw new SourceError("Merge keys are not read. Write the fields out.", keyLine);
      if (fields.has(name)) throw new SourceError(`"${name}" is given twice.`, keyLine);
      fields.set(name, convert(pair.value as Node | null, line, depth + 1));
    }
    return new FieldsNode(fields, at);
  }
  throw new SourceError("This can't be read.", at);
}

/** `title: {{name}}` without quotes reads as a set of fields inside another. Say what to do about it. */
function holeAsKey(key: Node | null): string | undefined {
  return isMap(key) ? 'Text that begins with {{ needs quotes, as in "{{name}}".' : undefined;
}

function scalar(node: Scalar, line: number | undefined): SourceNode {
  const { value } = node;
  if (value === null || value === undefined) return new ScalarNode("", null, line);
  const written = node.source ?? String(value);
  if (typeof value === "number") return new ScalarNode(written, exactNumber(written), line);
  if (typeof value === "boolean") return new ScalarNode(written, value, line);
  return new ScalarNode(String(value), String(value), line);
}
