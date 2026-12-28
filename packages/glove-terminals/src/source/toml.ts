import { FieldsNode, ListNode, ScalarNode, SourceError, checkDepth, exactNumber, type SourceNode } from "./node";

/** Reads TOML 1.0. */
export function readToml(text: string): SourceNode {
  return new TomlReader(text).document();
}

/**
 * How a table came to be, which decides what may still be added to it. One
 * that only a longer header named can still get a header of its own; one with
 * a header, one made by dotted keys and an inline one can't.
 */
type TableOrigin = "implied" | "header" | "dotted" | "inline";

class Table {
  readonly fields = new Map<string, Table | TableList | SourceNode>();
  constructor(public origin: TableOrigin, readonly line: number) {}
  node(): SourceNode {
    return new FieldsNode(new Map([...this.fields].map(([name, value]) => [name, nodeOf(value)])), this.line);
  }
}

/** The tables of `[[name]]` headers. A list written as a value is a {@link ListNode}, and takes no more. */
class TableList {
  readonly tables: Table[] = [];
  constructor(readonly line: number) {}
  node(): SourceNode {
    return new ListNode(this.tables.map((table) => table.node()), this.line);
  }
}

const nodeOf = (value: Table | TableList | SourceNode): SourceNode =>
  value instanceof Table || value instanceof TableList ? value.node() : value;

const BARE_KEY = /[A-Za-z0-9_-]+/y;
/** A number, a date or a word: everything up to what can follow a value. */
const TOKEN = /[^\s,\]}#=]+/y;
const TIME_AFTER_SPACE = / (?=\d{2}:\d{2}:\d{2})/y;

const DIGITS = "\\d(?:_?\\d)*";
const DECIMAL = "[+-]?(?:0|[1-9](?:_?\\d)*)";
const INTEGER = new RegExp(`^${DECIMAL}$`);
const FLOAT = new RegExp(`^${DECIMAL}(?:\\.${DIGITS}(?:[eE][+-]?${DIGITS})?|[eE][+-]?${DIGITS})$`);
const RADIX = /^0(?:x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)$/;
const SPECIAL = /^[+-]?(?:inf|nan)$/;
const DATE = "(\\d{4})-(\\d{2})-(\\d{2})";
const TIME = "(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d+)?";
const MOMENT = new RegExp(`^(?:${DATE}(?:[Tt ]${TIME}(?:[Zz]|[+-](\\d{2}):(\\d{2}))?)?|${TIME})$`);

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

class TomlReader {
  private at = 0;
  private line = 1;
  private readonly source: string;

  constructor(text: string) {
    this.source = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  }

  document(): SourceNode {
    const root = new Table("header", 1);
    let current = root;
    for (;;) {
      this.blank();
      if (this.at >= this.source.length) return root.node();
      if (this.source[this.at] === "[") current = this.header(root);
      else this.assign(current);
      this.endOfLine();
    }
  }

  private header(root: Table): Table {
    const { line } = this;
    const list = this.source.startsWith("[[", this.at);
    this.at += list ? 2 : 1;
    const path = this.key();
    this.expect(list ? "]]" : "]");
    const name = path.pop()!;
    let table = root;
    for (const step of path) {
      const found = table.fields.get(step);
      if (found === undefined) {
        const next = new Table("implied", line);
        table.fields.set(step, next);
        table = next;
      } else if (found instanceof TableList) table = found.tables.at(-1)!;
      else if (found instanceof Table && found.origin !== "inline") table = found;
      else throw new SourceError(`"${step}" already holds a value, so it can't have a table in it.`, line);
    }
    const found = table.fields.get(name);
    if (list) {
      if (found !== undefined && !(found instanceof TableList)) throw this.twice(name, line);
      const entries = found ?? new TableList(line);
      const next = new Table("header", line);
      entries.tables.push(next);
      table.fields.set(name, entries);
      return next;
    }
    if (found === undefined) {
      const next = new Table("header", line);
      table.fields.set(name, next);
      return next;
    }
    if (!(found instanceof Table) || found.origin !== "implied") throw this.twice(name, line);
    found.origin = "header";
    return found;
  }

  /** `key = value`, with a dotted key making the tables it goes through. */
  private assign(table: Table, depth = 0): void {
    const { line } = this;
    const path = this.key();
    this.space();
    this.expect("=");
    this.space();
    const name = path.pop()!;
    let target = table;
    for (const step of path) {
      const found = target.fields.get(step);
      if (found === undefined) {
        const next = new Table("dotted", line);
        target.fields.set(step, next);
        target = next;
      } else if (found instanceof Table && found.origin === "dotted") target = found;
      else throw this.twice(step, line);
    }
    if (target.fields.has(name)) throw this.twice(name, line);
    target.fields.set(name, this.value(depth + 1));
  }

  private key(): string[] {
    const path: string[] = [];
    for (;;) {
      this.space();
      const next = this.source[this.at];
      if (next === '"' || next === "'") {
        if (this.source.startsWith(next.repeat(3), this.at)) throw new SourceError("A key can't take several lines.", this.line);
        path.push(next === '"' ? this.basicString() : this.literalString());
      } else {
        const bare = this.match(BARE_KEY);
        if (bare === undefined) throw this.unexpected("a key");
        path.push(bare);
      }
      checkDepth(path.length, this.line);
      this.space();
      if (this.source[this.at] !== ".") return path;
      this.at++;
    }
  }

  private value(depth: number): Table | SourceNode {
    checkDepth(depth, this.line);
    const { line } = this;
    const next = this.source[this.at];
    if (next === '"' || next === "'") {
      const long = this.source.startsWith(next.repeat(3), this.at);
      const text = long ? this.longString(next) : next === '"' ? this.basicString() : this.literalString();
      return new ScalarNode(text, text, line);
    }
    if (next === "[") return this.array(depth);
    if (next === "{") return this.inlineTable(depth);
    return this.token();
  }

  private token(): SourceNode {
    const { line } = this;
    let written = this.match(TOKEN);
    if (written === undefined) throw this.unexpected("a value");
    if (/^\d{4}-\d{2}-\d{2}$/.test(written) && this.match(TIME_AFTER_SPACE) !== undefined) written += ` ${this.match(TOKEN)}`;
    if (written === "true" || written === "false") return new ScalarNode(written, written === "true", line);
    if (INTEGER.test(written) || FLOAT.test(written)) return new ScalarNode(written, exactNumber(written.replaceAll("_", "").replace(/^\+/, "")), line);
    if (RADIX.test(written)) return new ScalarNode(written, exactNumber(written.replaceAll("_", "")), line);
    if (SPECIAL.test(written) || isMoment(written)) return new ScalarNode(written, written, line);
    throw new SourceError(`${JSON.stringify(written)} is not a value. Text needs quotes.`, line);
  }

  private array(depth: number): SourceNode {
    const { line } = this;
    const items: Array<Table | SourceNode> = [];
    this.at++;
    for (;;) {
      this.blank();
      if (this.source[this.at] === "]") break;
      if (this.at >= this.source.length) throw new SourceError("The list is never closed.", line);
      items.push(this.value(depth + 1));
      this.blank();
      if (this.source[this.at] === ",") this.at++;
      else if (this.source[this.at] !== "]") throw this.unexpected('"," or "]"');
    }
    this.at++;
    return new ListNode(items.map(nodeOf), line);
  }

  private inlineTable(depth: number): Table {
    const table = new Table("inline", this.line);
    this.at++;
    this.space();
    if (this.source[this.at] === "}") { this.at++; return table; }
    for (;;) {
      this.assign(table, depth);
      this.space();
      const next = this.source[this.at];
      if (next === "}") break;
      if (next !== ",") throw this.unexpected('"," or "}" on the same line');
      this.at++;
    }
    this.at++;
    return table;
  }

  private basicString(): string {
    let value = "";
    for (let from = ++this.at; ; ) {
      const char = this.source[this.at];
      if (char === undefined || char === "\n") throw new SourceError("The text is never closed with a quote.", this.line);
      if (char === '"') return value + this.written(from, this.at++);
      if (char !== "\\") { this.at++; continue; }
      value += this.written(from, this.at) + this.escape();
      from = this.at;
    }
  }

  private literalString(): string {
    const end = this.source.indexOf("'", ++this.at);
    if (end < 0 || this.source.slice(this.at, end).includes("\n")) throw new SourceError("The text is never closed with a quote.", this.line);
    const value = this.written(this.at, end);
    this.at = end + 1;
    return value;
  }

  /** Text in three quotes of either kind. A line break right after them isn't part of it. */
  private longString(quote: string): string {
    const { line } = this;
    this.at += 3;
    if (this.source[this.at] === "\n") this.newline();
    let value = "";
    for (;;) {
      const char = this.source[this.at];
      if (char === undefined) throw new SourceError("The text is never closed with three quotes.", line);
      if (char === quote && this.source.startsWith(quote.repeat(3), this.at)) {
        this.at += 3;
        // One or two more quotes belong to the text.
        for (let extra = 0; extra < 2 && this.source[this.at] === quote; extra++, this.at++) value += quote;
        return value;
      }
      if (char === "\\" && quote === '"') {
        const continued = /\\[ \t]*\n[ \t\n]*/y;
        continued.lastIndex = this.at;
        const skipped = continued.exec(this.source)?.[0];
        if (skipped === undefined) { value += this.escape(); continue; }
        this.at += skipped.length;
        this.line += skipped.split("\n").length - 1;
        continue;
      }
      value += this.written(this.at, this.at + 1);
      if (char === "\n") this.newline();
      else this.at++;
    }
  }

  private escape(): string {
    const kind = this.source[this.at + 1];
    const plain = kind === undefined ? undefined : ESCAPES[kind];
    if (plain !== undefined) { this.at += 2; return plain; }
    const size = kind === "u" ? 4 : kind === "U" ? 8 : 0;
    const code = this.source.slice(this.at + 2, this.at + 2 + size);
    const point = parseInt(code, 16);
    if (!size || code.length !== size || !/^[0-9A-Fa-f]+$/.test(code) || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
      throw new SourceError(`\\${kind ?? ""} is not an escape. Write \\\\ for a backslash.`, this.line);
    }
    this.at += 2 + size;
    return String.fromCodePoint(point);
  }

  /** Part of the source as it stands, which may hold no control characters. */
  private written(from: number, to: number): string {
    const part = this.source.slice(from, to);
    if (CONTROL.test(part)) throw new SourceError("A control character has to be written as an escape, inside double quotes.", this.line);
    return part;
  }

  /** Spaces, comments and line breaks. */
  private blank(): void {
    for (;;) {
      this.space();
      const next = this.source[this.at];
      if (next === "#") this.comment();
      else if (next === "\n") this.newline();
      else return;
    }
  }

  private endOfLine(): void {
    this.space();
    if (this.source[this.at] === "#") this.comment();
    if (this.at < this.source.length && this.source[this.at] !== "\n") throw this.unexpected("the end of the line");
  }

  private comment(): void {
    const end = this.source.indexOf("\n", this.at);
    const to = end < 0 ? this.source.length : end;
    this.written(this.at, to);
    this.at = to;
  }

  private newline(): void { this.at++; this.line++; }
  private space(): void { while (this.source[this.at] === " " || this.source[this.at] === "\t") this.at++; }

  private match(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source)?.[0];
    if (found !== undefined) this.at += found.length;
    return found;
  }

  private expect(text: string): void {
    if (!this.source.startsWith(text, this.at)) throw this.unexpected(`"${text}"`);
    this.at += text.length;
  }

  private twice(name: string, line: number): SourceError {
    return new SourceError(`"${name}" is given twice.`, line);
  }

  private unexpected(wanted: string): SourceError {
    const found = this.at >= this.source.length ? "the end" : JSON.stringify(this.source.slice(this.at, this.at + 12));
    return new SourceError(`Expected ${wanted}, found ${found}.`, this.line);
  }
}

function isMoment(written: string): boolean {
  const parts = MOMENT.exec(written);
  if (!parts) return false;
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute, onlyHour, onlyMinute, onlySecond] = parts.slice(1).map((part) => part === undefined ? undefined : Number(part));
  if (month !== undefined && (month < 1 || month > 12 || day! < 1 || day! > new Date(Date.UTC(year!, month, 0)).getUTCDate())) return false;
  return (hour ?? onlyHour ?? 0) < 24 && (minute ?? onlyMinute ?? 0) < 60 && (second ?? onlySecond ?? 0) <= 60 && (offsetHour ?? 0) < 24 && (offsetMinute ?? 0) < 60;
}
