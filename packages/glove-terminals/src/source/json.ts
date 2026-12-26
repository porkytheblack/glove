import { FieldsNode, ListNode, ScalarNode, SourceError, checkDepth, exactNumber, type SourceNode } from "./node";

/** The text ended in the middle of something. */
class EndOfText extends SourceError {}

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERALS: ReadonlyArray<readonly [string, boolean | null]> = [["true", true], ["false", false], ["null", null]];

/** Reads JSON (RFC 8259). With `partial`, text that stops short gives what is complete of it. */
export function readJson(text: string, partial = false): SourceNode {
  return new JsonReader(text, partial).document();
}

class JsonReader {
  private at = 0;
  private line = 1;
  constructor(private readonly source: string, private readonly partial: boolean) {}

  document(): SourceNode {
    const value = this.value(0);
    this.space();
    if (this.at < this.source.length) throw new SourceError("There is text after the end of the JSON.", this.line);
    return value;
  }

  private value(depth: number): SourceNode {
    checkDepth(depth, this.line);
    this.space();
    const next = this.source[this.at];
    if (next === undefined) throw this.end();
    if (next === "{") return this.object(depth);
    if (next === "[") return this.array(depth);
    if (next === '"') {
      const { line } = this;
      const value = this.string();
      return new ScalarNode(value, value, line);
    }
    return this.literal() ?? this.number();
  }

  private object(depth: number): SourceNode {
    const { line } = this;
    const fields = new Map<string, SourceNode>();
    this.at++;
    this.members("}", () => {
      if (this.source[this.at] !== '"') throw this.unexpected("a field name in double quotes");
      const name = this.string();
      this.space();
      this.expect(":");
      const value = this.value(depth + 1);
      // The last one counts, and stands where it was written.
      fields.delete(name);
      fields.set(name, value);
    });
    return new FieldsNode(fields, line);
  }

  private array(depth: number): SourceNode {
    const { line } = this;
    const items: SourceNode[] = [];
    this.at++;
    this.members("]", () => { items.push(this.value(depth + 1)); });
    return new ListNode(items, line);
  }

  /** The comma-separated members of a container, up to its `close`. */
  private members(close: string, member: () => void): void {
    try {
      this.space();
      if (this.source[this.at] === close) { this.at++; return; }
      for (;;) {
        this.space();
        if (this.at >= this.source.length) throw this.end();
        member();
        this.space();
        const next = this.source[this.at];
        if (next === undefined) throw this.end();
        if (next === close) { this.at++; return; }
        if (next !== ",") throw this.unexpected(`"," or "${close}"`);
        this.at++;
      }
    } catch (error) {
      if (!(this.partial && error instanceof EndOfText)) throw error;
      this.at = this.source.length;
    }
  }

  private string(): string {
    let value = "";
    for (let from = ++this.at; ; ) {
      const char = this.source[this.at];
      if (char === undefined) throw this.end();
      if (char === '"') return value + this.source.slice(from, this.at++);
      if (char < " ") throw new SourceError("A line break or control character in text has to be written as an escape, such as \\n.", this.line);
      if (char !== "\\") { this.at++; continue; }
      value += this.source.slice(from, this.at);
      const escape = this.source[this.at + 1];
      if (escape === undefined) throw this.end();
      if (escape === "u") {
        const code = this.source.slice(this.at + 2, this.at + 6);
        if (this.at + 6 > this.source.length) throw this.end();
        if (!/^[0-9a-fA-F]{4}$/.test(code)) throw this.unexpected("four hex digits after \\u");
        value += String.fromCharCode(parseInt(code, 16));
        this.at += 6;
      } else {
        const plain = ESCAPES[escape];
        if (plain === undefined) throw new SourceError(`\\${escape} is not an escape.`, this.line);
        value += plain;
        this.at += 2;
      }
      from = this.at;
    }
  }

  private literal(): SourceNode | undefined {
    const rest = this.source.slice(this.at, this.at + 5);
    for (const [word, value] of LITERALS) {
      if (rest.startsWith(word)) {
        this.at += word.length;
        return new ScalarNode(word, value, this.line);
      }
      if (this.at + rest.length === this.source.length && word.startsWith(rest)) throw this.end();
    }
    return undefined;
  }

  private number(): SourceNode {
    NUMBER.lastIndex = this.at;
    const written = NUMBER.exec(this.source)?.[0];
    if (written === undefined) {
      if (this.source.slice(this.at) === "-") throw this.end();
      throw this.unexpected("a value");
    }
    this.at += written.length;
    // More digits may still be coming.
    if (this.partial && this.at === this.source.length) throw this.end();
    return new ScalarNode(written, exactNumber(written), this.line);
  }

  private space(): void {
    for (; this.at < this.source.length; this.at++) {
      const char = this.source[this.at];
      if (char === "\n") this.line++;
      else if (char !== " " && char !== "\t" && char !== "\r") return;
    }
  }

  private expect(char: string): void {
    if (this.at >= this.source.length) throw this.end();
    if (this.source[this.at] !== char) throw this.unexpected(`"${char}"`);
    this.at++;
  }

  private unexpected(wanted: string): SourceError {
    return new SourceError(`Expected ${wanted}, found ${JSON.stringify(this.source.slice(this.at, this.at + 12))}.`, this.line);
  }

  private end(): EndOfText {
    return new EndOfText("The JSON ends too early.", this.line);
  }
}
