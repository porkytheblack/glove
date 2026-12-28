import { ScalarNode, SourceError, checkDepth, plainObject, type SourceNode } from "./node";
import { readJson } from "./json";

/**
 * Reads XML 1.0 as fields: an element is a field, an attribute a field that
 * holds text, and `<item>` an entry of a list. There is no document type, no
 * entity declaration and no processing instruction, so nothing in the text
 * can stand for something else. With `partial`, elements still open when the
 * text stops are closed there.
 */
export function readXml(text: string, partial = false): SourceNode {
  return new XmlReader(text, partial).document();
}

const NAME = /[A-Za-z_\u0080-\uffff][\w.\-\u0080-\uffff]*/y;
const ATTRIBUTE = /\s+([A-Za-z_\u0080-\uffff][\w.\-\u0080-\uffff]*)\s*=\s*("[^"<]*"|'[^'<]*')/y;
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** An attribute: text, unless it is asked for as free data and reads as a number, true, false or null. */
class AttributeNode extends ScalarNode {
  constructor(private readonly value_: string, line: number) { super(value_, value_, line); }
  override data(): unknown {
    return /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(this.value_) ? readJson(this.value_).data() : this.value_;
  }
}

class ElementNode implements SourceNode {
  readonly attributes = new Map<string, SourceNode>();
  readonly children: ElementNode[] = [];
  content = "";
  /** False for one the text stopped in the middle of. */
  closed = false;
  constructor(readonly name: string, readonly line: number) {}

  get nothing(): boolean { return false; }

  text(): string | undefined {
    return this.children.length ? undefined : unindent(this.content);
  }

  entries(): ReadonlyArray<SourceNode> | undefined {
    if (this.children.length) return this.children.every((child) => child.name === "item") ? this.children : undefined;
    return this.content.trim() || this.attributes.size ? undefined : [];
  }

  fields(): ReadonlyMap<string, SourceNode> | undefined {
    if (!this.children.length && !this.attributes.size && this.content.trim()) return undefined;
    const fields = new Map<string, SourceNode>(this.attributes);
    for (const child of this.children) {
      if (fields.has(child.name)) throw new SourceError(`"${child.name}" is given twice. The entries of a list go in <item> elements.`, child.line);
      fields.set(child.name, child);
    }
    // Words beside fields belong to none of them. Under this name they are reported, not lost.
    if (this.content.trim()) fields.set("(text)", new ScalarNode(unindent(this.content), unindent(this.content), this.line));
    return fields;
  }

  data(): unknown {
    const text = this.text();
    if (text !== undefined && !this.attributes.size) return text === "" ? "" : this.json(text);
    const entries = this.attributes.size ? undefined : this.entries();
    return entries ? entries.map((entry) => entry.data()) : plainObject([...this.fields()!].map(([name, field]) => [name, field.data()]));
  }

  /** Free data is written as JSON inside its element. Words that aren't JSON are taken as text. */
  private json(text: string): unknown {
    try {
      return readJson(text).data();
    } catch (error) {
      if (!/^[[{"]/.test(text)) return text;
      throw new SourceError(`<${this.name}> holds data, which is written as JSON. ${(error as Error).message}`, this.line);
    }
  }
}

class XmlReader {
  private at = 0;
  private line = 1;
  constructor(private readonly source: string, private readonly partial: boolean) {}

  document(): SourceNode {
    const root = new ElementNode("", 1);
    if (this.source.startsWith("\uFEFF")) this.at = 1;
    const declaration = /<\?xml\s[^?]*\?>/y;
    declaration.lastIndex = this.at;
    this.skip(declaration.exec(this.source)?.[0].length ?? 0);
    this.inside(root, 0);
    if (root.content.trim()) throw new SourceError("There is text outside any element.", 1);
    // A file has one element around it all, and it says nothing of its own.
    const [only] = root.children;
    return root.children.length === 1 && only!.name === "terminal" ? only! : root;
  }

  /** Everything up to the element's own end tag, or to the end of the text for the root. */
  private inside(element: ElementNode, depth: number): void {
    checkDepth(depth, element.line);
    const { source } = this;
    while (this.at < source.length) {
      const next = source.indexOf("<", this.at);
      if (next !== this.at) {
        const to = next < 0 ? source.length : next;
        element.content += this.decode(source.slice(this.at, to));
        this.skip(to - this.at);
        continue;
      }
      if (source.startsWith("</", this.at)) {
        const end = source.indexOf(">", this.at);
        if (end < 0) return this.stopped(element);
        const name = source.slice(this.at + 2, end).trimEnd();
        if (name !== element.name) throw new SourceError(element.name ? `</${name}> closes nothing: <${element.name}> from line ${element.line} is still open.` : `</${name}> closes nothing.`, this.line);
        this.skip(end + 1 - this.at);
        element.closed = true;
        return;
      }
      if (source.startsWith("<!--", this.at)) {
        const end = source.indexOf("-->", this.at + 4);
        if (end < 0) return this.stopped(element, "A comment is never closed.");
        this.skip(end + 3 - this.at);
        continue;
      }
      if (source.startsWith("<![CDATA[", this.at)) {
        const end = source.indexOf("]]>", this.at);
        if (end < 0) return this.stopped(element, "A CDATA section is never closed.");
        element.content += source.slice(this.at + 9, end);
        this.skip(end + 3 - this.at);
        continue;
      }
      if (this.partial && source.indexOf(">", this.at) < 0) return this.stopped(element);
      if (source.startsWith("<!", this.at)) throw new SourceError("A document type or entity declaration is not read.", this.line);
      if (source.startsWith("<?", this.at)) throw new SourceError("Processing instructions are not read.", this.line);
      const child = this.element(depth);
      // Without its end tag an element of only text may still get more of it.
      if (child.closed || child.children.length || child.attributes.size) element.children.push(child);
    }
    if (element.name) this.stopped(element);
  }

  private element(depth: number): ElementNode {
    const { source } = this;
    this.at++;
    NAME.lastIndex = this.at;
    const name = NAME.exec(source)?.[0];
    if (name === undefined) throw new SourceError('A "<" that begins no element has to be written &lt;.', this.line);
    const element = new ElementNode(name, this.line);
    this.at += name.length;
    for (;;) {
      ATTRIBUTE.lastIndex = this.at;
      const found = ATTRIBUTE.exec(source);
      if (!found) break;
      const [written, attribute, quoted] = found as unknown as [string, string, string];
      this.skip(written.length);
      if (element.attributes.has(attribute)) throw new SourceError(`"${attribute}" is given twice.`, this.line);
      element.attributes.set(attribute, new AttributeNode(this.decode(quoted.slice(1, -1).replace(/[\t\r\n]/g, " ")), this.line));
    }
    const end = /\s*(\/?)>/y;
    end.lastIndex = this.at;
    const close = end.exec(source);
    if (!close) throw new SourceError(`<${name}> can't be read. Attributes are written name="value".`, this.line);
    this.skip(close[0].length);
    if (close[1]) element.closed = true;
    else this.inside(element, depth + 1);
    return element;
  }

  private stopped(element: ElementNode, problem = `<${element.name}> is never closed.`): void {
    if (!this.partial) throw new SourceError(problem, element.line);
    this.at = this.source.length;
  }

  private decode(text: string): string {
    return text.replace(/\r\n?/g, "\n").replace(/&([^;\s&]{0,12};?)/g, (written, name: string) => {
      const entity = name.endsWith(";") ? name.slice(0, -1) : undefined;
      if (entity !== undefined && Object.hasOwn(ENTITIES, entity)) return ENTITIES[entity]!;
      const code = entity === undefined ? null : /^#(?:x([0-9A-Fa-f]+)|(\d+))$/.exec(entity);
      const point = code ? parseInt(code[1] ?? code[2]!, code[1] ? 16 : 10) : NaN;
      if (point === 9 || point === 10 || point === 13 || (point >= 32 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff))) return String.fromCodePoint(point);
      if (this.partial) return "";
      throw new SourceError(`${JSON.stringify(written)} is not an entity. An & is written &amp;.`, this.line);
    });
  }

  private skip(length: number): void {
    for (const to = this.at + length; this.at < to; this.at++) if (this.source[this.at] === "\n") this.line++;
  }
}

/** Trim the text at both ends, and take away the indentation its lines share. */
function unindent(text: string): string {
  const lines = text.split("\n");
  const shared = Math.min(...lines.slice(1).filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return lines.map((line, index) => index && Number.isFinite(shared) ? line.slice(shared) : line).join("\n").trim();
}
