/**
 * Parsing source files into outlines: definitions, imports and name-based
 * references, with tree-sitter grammars compiled to WebAssembly.
 *
 * tree-sitter rather than the TypeScript compiler API: one code path covers
 * TypeScript, TSX, JavaScript, Python, Go and Rust; it starts in tens of
 * milliseconds where loading `typescript` takes hundreds; it installs from
 * npm with no native build (the grammar packages ship their .wasm files).
 * What it gives up is types: everything here is syntax and names, and the
 * results say so. Types come from a `SemanticProvider` when there is one.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { Language, Node, Parser as ParserType, TreeCursor } from "web-tree-sitter";

export type Grammar = "typescript" | "tsx" | "python" | "go" | "rust";
export type LanguageName = "typescript" | "javascript" | "python" | "go" | "rust";

export type SymbolKind =
  | "class" | "interface" | "type" | "enum" | "function" | "method" | "property"
  | "const" | "variable" | "namespace" | "struct" | "trait" | "module" | "macro";

export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  /** 1-based, inclusive. */
  line: number;
  endLine: number;
  /** The enclosing class, interface, namespace, impl type or module, dotted. */
  container?: string;
  exported: boolean;
  /** The declaration up to its body, whitespace collapsed, bounded. */
  signature: string;
  /** A hash of what callers depend on: the header, or the whole text for types. */
  shape: string;
  /** The comment or docstring attached to it, bounded. */
  doc?: string;
}

export interface CodeImport {
  /** As written: "./service.js", "glove-core", "os.path", "crate::a::b". */
  source: string;
  /** Names imported or re-exported; "*" for a namespace. */
  names: string[];
  line: number;
  /** An `export … from`. */
  reexport: boolean;
}

/**
 * A name a file exports for something under another name: `export { x as y }`
 * (target `x`), `export { x as y } from "./m"`, `export { default as y } from
 * "./m"` (target `default`), `export * as ns from "./m"` (target `*`, the
 * module itself), and `export default x` (name `default`).
 */
export interface CodeAlias {
  name: string;
  target: string;
  /** The module it comes from, as written; absent when the target is in this file. */
  source?: string;
  line: number;
}

export interface CodeRef {
  name: string;
  line: number;
  /** The name is called or constructed here, not just mentioned. */
  call: boolean;
}

export interface SyntaxError {
  line: number;
  column: number;
  message: string;
}

export interface ParsedFile {
  language: LanguageName;
  lines: number;
  symbols: CodeSymbol[];
  imports: CodeImport[];
  refs: CodeRef[];
  errors: SyntaxError[];
  /** Exported aliases; TypeScript and JavaScript only. */
  aliases?: CodeAlias[];
}

const EXTENSIONS: Record<string, { grammar: Grammar; language: LanguageName }> = {
  ".ts": { grammar: "typescript", language: "typescript" },
  ".mts": { grammar: "typescript", language: "typescript" },
  ".cts": { grammar: "typescript", language: "typescript" },
  ".tsx": { grammar: "tsx", language: "typescript" },
  // The TSX grammar is a superset of JavaScript with JSX, which plain .js files often contain.
  ".js": { grammar: "tsx", language: "javascript" },
  ".mjs": { grammar: "tsx", language: "javascript" },
  ".cjs": { grammar: "tsx", language: "javascript" },
  ".jsx": { grammar: "tsx", language: "javascript" },
  ".py": { grammar: "python", language: "python" },
  ".pyi": { grammar: "python", language: "python" },
  ".go": { grammar: "go", language: "go" },
  ".rs": { grammar: "rust", language: "rust" },
};

const WASM: Record<Grammar, string> = {
  typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
  tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
  python: "tree-sitter-python/tree-sitter-python.wasm",
  go: "tree-sitter-go/tree-sitter-go.wasm",
  rust: "tree-sitter-rust/tree-sitter-rust.wasm",
};

/** Files larger than this are not parsed: they are generated or minified, and an outline of them helps nobody. */
export const MAX_PARSE_BYTES = 1_000_000;

export function languageOf(path: string): { grammar: Grammar; language: LanguageName } | undefined {
  const dot = path.lastIndexOf(".");
  if (dot < 0 || path.endsWith(".min.js")) return undefined;
  return EXTENSIONS[path.slice(dot).toLowerCase()];
}

export function isIndexable(path: string): boolean {
  return languageOf(path) !== undefined;
}

const require = createRequire(import.meta.url);
let runtime: Promise<{ parser: ParserType; Language: typeof Language }> | undefined;
const loaded = new Map<Grammar, Promise<Language>>();

function load(): Promise<{ parser: ParserType; Language: typeof Language }> {
  runtime ??= (async () => {
    const module = await import("web-tree-sitter");
    await module.Parser.init();
    return { parser: new module.Parser(), Language: module.Language };
  })();
  return runtime;
}

async function grammar(name: Grammar): Promise<Language> {
  let pending = loaded.get(name);
  if (!pending) {
    pending = load().then(({ Language: Lang }) => Lang.load(require.resolve(WASM[name])));
    loaded.set(name, pending);
  }
  return pending;
}

export function shapeHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function collapse(text: string, max = 240): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The text of `node` before its body, or all of it when it has none. */
function header(node: Node, bodyField = "body"): string {
  const body = node.childForFieldName(bodyField);
  const text = node.text;
  if (!body) return text;
  return text.slice(0, Math.max(0, body.startIndex - node.startIndex));
}

function stripQuotes(text: string): string {
  return text.replace(/^[`'"]|[`'"]$/g, "");
}

/** Comments directly above `node`, without their markers. */
function leadingDoc(node: Node): string | undefined {
  const parts: string[] = [];
  let line = node.startPosition.row;
  for (let sibling = node.previousNamedSibling; sibling; sibling = sibling.previousNamedSibling) {
    if (!/comment/.test(sibling.type)) break;
    if (sibling.endPosition.row < line - 1) break;
    parts.unshift(sibling.text);
    line = sibling.startPosition.row;
  }
  if (!parts.length) return undefined;
  const text = parts.join("\n")
    .replace(/^\s*\/\*\*?|\*\/\s*$/gm, "")
    .replace(/^\s*(\*|\/\/\/?|#)\s?/gm, "")
    .trim();
  return text ? collapse(text, 300) : undefined;
}

class Collector {
  readonly symbols: CodeSymbol[] = [];
  readonly imports: CodeImport[] = [];
  readonly aliases: CodeAlias[] = [];

  add(node: Node, name: string, kind: SymbolKind, options: { container?: string; exported: boolean; signature: string; shape?: string; docNode?: Node; doc?: string }): void {
    const doc = options.doc ?? leadingDoc(options.docNode ?? node);
    this.symbols.push({
      name, kind,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(options.container ? { container: options.container } : {}),
      exported: options.exported,
      // Comments inside a declaration (a documented union member) are noise in a one-line signature.
      signature: collapse(options.signature.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/[^\n]*/g, " ")),
      shape: shapeHash((options.shape ?? options.signature).replace(/\s+/g, " ").trim()),
      ...(doc ? { doc } : {}),
    });
  }
}

const join = (container: string | undefined, name: string) => (container ? `${container}.${name}` : name);

// ── TypeScript, TSX, JavaScript ──────────────────────────────────────────

function tsNames(clause: Node | null): string[] {
  if (!clause) return [];
  const names: string[] = [];
  for (const child of clause.namedChildren) {
    if (!child) continue;
    if (child.type === "identifier") names.push(child.text);
    else if (child.type === "namespace_import") names.push("*");
    else if (child.type === "named_imports") {
      for (const spec of child.namedChildren) {
        const name = spec?.childForFieldName("name");
        if (name) names.push(name.text);
      }
    }
  }
  return names;
}

function isPrivateMember(node: Node): boolean {
  const name = node.childForFieldName("name");
  if (name?.type === "private_property_identifier") return true;
  return node.namedChildren.some((child) => child?.type === "accessibility_modifier" && child.text !== "public");
}

function requireSource(value: Node | null): string | undefined {
  if (!value) return undefined;
  if (value.type === "await_expression") value = value.namedChild(0);
  if (value?.type !== "call_expression") return undefined;
  const fn = value.childForFieldName("function");
  if (fn?.text !== "require" && fn?.type !== "import") return undefined;
  const first = value.childForFieldName("arguments")?.namedChild(0);
  return first?.type === "string" ? stripQuotes(first.text) : undefined;
}

function extractTs(root: Node, out: Collector): void {
  const localExports = new Set<string>();

  const members = (body: Node | null, container: string, exported: boolean) => {
    for (const member of body?.namedChildren ?? []) {
      if (!member) continue;
      const name = member.childForFieldName("name");
      if (!name) continue;
      const visible = exported && !isPrivateMember(member);
      switch (member.type) {
        case "method_definition":
        case "method_signature":
        case "abstract_method_signature": {
          const head = header(member);
          out.add(member, name.text, "method", { container, exported: visible, signature: head });
          break;
        }
        case "public_field_definition":
        case "property_signature": {
          const value = member.childForFieldName("value");
          const text = value ? member.text.slice(0, value.startIndex - member.startIndex).replace(/=\s*$/, "") : member.text;
          const fnValue = value && /^(arrow_function|function_expression|function)$/.test(value.type);
          out.add(member, name.text, fnValue ? "method" : "property", { container, exported: visible, signature: fnValue ? `${text}= ${header(value!)}` : text });
          break;
        }
      }
    }
  };

  const visit = (node: Node, container: string | undefined, exported: boolean, docNode?: Node) => {
    const name = node.childForFieldName("name");
    const opts = (signature: string, shape?: string) => ({
      exported, signature, ...(container ? { container } : {}), ...(shape !== undefined ? { shape } : {}), ...(docNode ? { docNode } : {}),
    });
    switch (node.type) {
      case "export_statement": {
        const declaration = node.childForFieldName("declaration");
        const source = node.childForFieldName("source");
        const line = node.startPosition.row + 1;
        const isDefault = node.children.some((child) => child?.type === "default");
        if (declaration) {
          const declared = declaration.childForFieldName("name");
          if (isDefault && declared) out.aliases.push({ name: "default", target: declared.text, line });
          visit(declaration, container, true, node);
          return;
        }
        const value = node.childForFieldName("value");
        if (value) {
          if (value.type === "identifier") {
            localExports.add(value.text);
            if (isDefault) out.aliases.push({ name: "default", target: value.text, line });
          } else if (/class|function/.test(value.type)) {
            const declared = value.childForFieldName("name");
            if (isDefault && declared) out.aliases.push({ name: "default", target: declared.text, line });
            visit(value, container, true, node);
          }
          return;
        }
        const from = source ? stripQuotes(source.text) : undefined;
        const clause = node.namedChildren.find((child) => child?.type === "export_clause");
        const names: string[] = [];
        for (const spec of clause?.namedChildren ?? []) {
          const local = spec?.childForFieldName("name");
          if (!local) continue;
          names.push(local.text);
          if (!source) localExports.add(local.text);
          const alias = spec?.childForFieldName("alias");
          if (alias && alias.text !== local.text) out.aliases.push({ name: alias.text, target: local.text, ...(from ? { source: from } : {}), line });
        }
        if (from) {
          const star = node.namedChildren.find((child) => child?.type === "namespace_export");
          const ns = star?.namedChildren.find((child) => child?.type === "identifier");
          if (ns) out.aliases.push({ name: ns.text, target: "*", source: from, line });
          out.imports.push({ source: from, names: clause ? names : ["*"], line, reexport: true });
        }
        return;
      }
      case "ambient_declaration":
        for (const child of node.namedChildren) if (child) visit(child, container, exported, docNode ?? node);
        return;
      case "expression_statement": {
        const inner = node.namedChild(0);
        if (inner && /^(internal_module|module)$/.test(inner.type)) visit(inner, container, exported, docNode ?? node);
        else {
          const source = requireSource(inner);
          if (source) out.imports.push({ source, names: [], line: node.startPosition.row + 1, reexport: false });
        }
        return;
      }
      case "class_declaration":
      case "abstract_class_declaration":
      case "class": {
        const className = name?.text ?? "default";
        out.add(node, className, "class", opts(header(node)));
        members(node.childForFieldName("body"), join(container, className), exported);
        return;
      }
      case "function_declaration":
      case "generator_function_declaration":
      case "function_signature":
      case "function_expression":
      case "function":
        out.add(node, name?.text ?? "default", "function", opts(header(node)));
        return;
      case "lexical_declaration":
      case "variable_declaration": {
        const constant = node.child(0)?.text === "const";
        for (const declarator of node.namedChildren) {
          if (declarator?.type !== "variable_declarator") continue;
          const id = declarator.childForFieldName("name");
          const value = declarator.childForFieldName("value");
          const source = requireSource(value);
          if (source) {
            const names = id?.type === "identifier" ? [id.text] : (id?.namedChildren ?? []).map((child) => child?.text ?? "").filter(Boolean);
            out.imports.push({ source, names, line: declarator.startPosition.row + 1, reexport: false });
            continue;
          }
          if (id?.type !== "identifier") continue;
          const isFn = value && /^(arrow_function|function_expression|function|generator_function)$/.test(value.type);
          const isClass = value?.type === "class";
          const before = value ? declarator.text.slice(0, value.startIndex - declarator.startIndex) : declarator.text;
          const keyword = node.child(0)?.text ?? "const";
          const signature = isFn ? `${keyword} ${before}${header(value!)}` : `${keyword} ${before.replace(/=\s*$/, "")}`;
          out.add(declarator, id.text, isFn ? "function" : isClass ? "class" : constant ? "const" : "variable", {
            exported, signature, ...(container ? { container } : {}), docNode: docNode ?? node,
          });
          if (isClass) members(value!.childForFieldName("body"), join(container, id.text), exported);
        }
        return;
      }
      case "interface_declaration": {
        out.add(node, name?.text ?? "?", "interface", opts(header(node), node.text));
        members(node.childForFieldName("body"), join(container, name?.text ?? "?"), exported);
        return;
      }
      case "type_alias_declaration":
        out.add(node, name?.text ?? "?", "type", opts(node.text));
        return;
      case "enum_declaration":
        out.add(node, name?.text ?? "?", "enum", opts(header(node), node.text));
        return;
      case "internal_module":
      case "module": {
        const moduleName = stripQuotes(name?.text ?? "?");
        out.add(node, moduleName, "namespace", opts(header(node)));
        for (const child of node.childForFieldName("body")?.namedChildren ?? []) if (child) visit(child, join(container, moduleName), exported);
        return;
      }
      case "import_statement": {
        const source = node.childForFieldName("source");
        if (source) {
          const clause = node.namedChildren.find((child) => child?.type === "import_clause") ?? null;
          out.imports.push({ source: stripQuotes(source.text), names: tsNames(clause), line: node.startPosition.row + 1, reexport: false });
        }
        return;
      }
    }
  };

  for (const child of root.namedChildren) if (child) visit(child, undefined, false);
  if (localExports.size) {
    for (const symbol of out.symbols) if (!symbol.container && localExports.has(symbol.name)) symbol.exported = true;
  }
  // A member of an exported class is public API unless marked private; a later `export { A }` reaches it too.
  const exportedContainers = new Set(out.symbols.filter((symbol) => symbol.exported && /class|interface|namespace/.test(symbol.kind)).map((symbol) => join(symbol.container, symbol.name)));
  for (const symbol of out.symbols) {
    if (symbol.container && !symbol.exported && exportedContainers.has(symbol.container) && !symbol.signature.startsWith("private ") && !symbol.name.startsWith("#")) symbol.exported = true;
  }
}

// ── Python ────────────────────────────────────────────────────────────────

function pyDocstring(body: Node | null): string | undefined {
  const first = body?.namedChild(0);
  if (first?.type !== "expression_statement") return undefined;
  const string = first.namedChild(0);
  if (string?.type !== "string") return undefined;
  return collapse(string.text.replace(/^[rbuRBU]*("""|'''|"|')|("""|'''|"|')$/g, ""), 300) || undefined;
}

function extractPython(root: Node, out: Collector): void {
  const visit = (node: Node, container: string | undefined, inClass: boolean, docNode?: Node) => {
    const name = node.childForFieldName("name");
    const visible = (text: string) => !text.startsWith("_") || /^__\w+__$/.test(text);
    switch (node.type) {
      case "decorated_definition": {
        const definition = node.childForFieldName("definition");
        if (definition) visit(definition, container, inClass, node);
        return;
      }
      case "class_definition": {
        const className = name?.text ?? "?";
        const body = node.childForFieldName("body");
        const doc = pyDocstring(body) ?? leadingDoc(docNode ?? node);
        out.add(docNode ?? node, className, "class", {
          exported: visible(className) && (!container || out.symbols.some((s) => join(s.container, s.name) === container && s.exported)),
          signature: header(node).replace(/:\s*$/, ""), ...(container ? { container } : {}), ...(doc ? { doc } : {}),
        });
        for (const child of body?.namedChildren ?? []) if (child) visit(child, join(container, className), true);
        return;
      }
      case "function_definition": {
        const fnName = name?.text ?? "?";
        const doc = pyDocstring(node.childForFieldName("body")) ?? leadingDoc(docNode ?? node);
        const parentExported = !container || out.symbols.some((s) => join(s.container, s.name) === container && s.exported);
        out.add(docNode ?? node, fnName, inClass ? "method" : "function", {
          exported: visible(fnName) && parentExported, signature: header(node).replace(/:\s*$/, ""),
          ...(container ? { container } : {}), ...(doc ? { doc } : {}),
        });
        return;
      }
      case "expression_statement": {
        const assignment = node.namedChild(0);
        if (assignment?.type !== "assignment") return;
        const left = assignment.childForFieldName("left");
        if (left?.type !== "identifier") return;
        const right = assignment.childForFieldName("right");
        const text = right ? assignment.text.slice(0, right.startIndex - assignment.startIndex).replace(/=\s*$/, "") : assignment.text;
        out.add(node, left.text, inClass ? "property" : /^[A-Z][A-Z0-9_]*$/.test(left.text) ? "const" : "variable", {
          exported: visible(left.text), signature: text, ...(container ? { container } : {}),
        });
        return;
      }
      case "import_statement":
        for (const child of node.namedChildren) {
          const dotted = child?.type === "aliased_import" ? child.childForFieldName("name") : child;
          if (dotted) out.imports.push({ source: dotted.text, names: [], line: node.startPosition.row + 1, reexport: false });
        }
        return;
      case "import_from_statement": {
        const module = node.childForFieldName("module_name");
        const names: string[] = [];
        for (const child of node.namedChildren) {
          if (!child || child === module || child.startIndex === module?.startIndex) continue;
          if (child.type === "wildcard_import") names.push("*");
          else if (child.type === "dotted_name") names.push(child.text);
          else if (child.type === "aliased_import") names.push(child.childForFieldName("name")?.text ?? child.text);
        }
        if (module) out.imports.push({ source: module.text, names, line: node.startPosition.row + 1, reexport: false });
        return;
      }
    }
  };
  for (const child of root.namedChildren) if (child) visit(child, undefined, false);
}

// ── Go ────────────────────────────────────────────────────────────────────

function extractGo(root: Node, out: Collector): void {
  const exported = (name: string) => /^[A-Z]/.test(name);
  for (const node of root.namedChildren) {
    if (!node) continue;
    switch (node.type) {
      case "import_declaration": {
        const specs: Node[] = [];
        for (const child of node.namedChildren) {
          if (child?.type === "import_spec") specs.push(child);
          else if (child?.type === "import_spec_list") for (const spec of child.namedChildren) if (spec?.type === "import_spec") specs.push(spec);
        }
        for (const spec of specs) {
          const path = spec.childForFieldName("path");
          const alias = spec.childForFieldName("name");
          if (path) out.imports.push({ source: stripQuotes(path.text), names: alias ? [alias.text] : [], line: spec.startPosition.row + 1, reexport: false });
        }
        break;
      }
      case "function_declaration": {
        const name = node.childForFieldName("name")?.text ?? "?";
        out.add(node, name, "function", { exported: exported(name), signature: header(node) });
        break;
      }
      case "method_declaration": {
        const name = node.childForFieldName("name")?.text ?? "?";
        const receiver = node.childForFieldName("receiver")?.text ?? "";
        const type = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\)\s*$/.exec(receiver)?.[1];
        out.add(node, name, "method", { exported: exported(name) && (!type || exported(type)), signature: header(node), ...(type ? { container: type } : {}) });
        break;
      }
      case "type_declaration":
        for (const spec of node.namedChildren) {
          if (!spec || !/^type_(spec|alias)$/.test(spec.type)) continue;
          const name = spec.childForFieldName("name")?.text ?? "?";
          const type = spec.childForFieldName("type");
          const kind: SymbolKind = type?.type === "struct_type" ? "struct" : type?.type === "interface_type" ? "interface" : "type";
          const first = spec.text.split("\n")[0]!;
          out.add(spec, name, kind, { exported: exported(name), signature: `type ${first.replace(/\{\s*$/, "").trim()}`, shape: spec.text, docNode: node });
          const fieldList = type?.type === "struct_type" ? type.namedChildren.find((child) => child?.type === "field_declaration_list") : type;
          for (const field of fieldList?.namedChildren ?? []) {
            if (!field) continue;
            if (field.type === "field_declaration") {
              for (const fieldName of field.namedChildren) {
                if (fieldName?.type !== "field_identifier") continue;
                out.add(field, fieldName.text, "property", { container: name, exported: exported(name) && exported(fieldName.text), signature: field.text });
              }
            } else if (/^method_(elem|spec)$/.test(field.type)) {
              const methodName = field.childForFieldName("name")?.text ?? "?";
              out.add(field, methodName, "method", { container: name, exported: exported(name) && exported(methodName), signature: field.text });
            }
          }
        }
        break;
      case "const_declaration":
      case "var_declaration":
        for (const spec of node.namedChildren) {
          if (!spec || !/_spec$/.test(spec.type)) continue;
          for (const child of spec.namedChildren) {
            if (child?.type !== "identifier") continue;
            out.add(spec, child.text, node.type === "const_declaration" ? "const" : "variable", { exported: exported(child.text), signature: `${node.type === "const_declaration" ? "const" : "var"} ${spec.text.split("=")[0]!}`, docNode: spec.parent?.type === node.type ? node : spec });
          }
        }
        break;
    }
  }
}

// ── Rust ──────────────────────────────────────────────────────────────────

function extractRust(root: Node, out: Collector): void {
  const pub = (node: Node) => node.namedChildren.some((child) => child?.type === "visibility_modifier");
  const typeName = (text: string) => /([A-Za-z_]\w*)\s*(?:<.*)?$/.exec(text.trim())?.[1] ?? text.trim();

  const visit = (node: Node, container: string | undefined, inheritPub?: boolean, inType = false) => {
    const name = node.childForFieldName("name")?.text ?? "?";
    const where = container ? { container } : {};
    const exported = inheritPub ?? pub(node);
    switch (node.type) {
      case "function_item":
      case "function_signature_item":
        out.add(node, name, inType ? "method" : "function", { exported, signature: header(node).replace(/;\s*$/, ""), ...where });
        return;
      case "struct_item":
      case "union_item":
      case "enum_item": {
        out.add(node, name, node.type === "enum_item" ? "enum" : "struct", { exported, signature: header(node), shape: node.text, ...where });
        const body = node.childForFieldName("body");
        for (const field of body?.namedChildren ?? []) {
          if (field?.type !== "field_declaration") continue;
          const fieldName = field.childForFieldName("name")?.text;
          if (fieldName) out.add(field, fieldName, "property", { container: join(container, name), exported: exported && pub(field), signature: field.text });
        }
        return;
      }
      case "trait_item": {
        out.add(node, name, "trait", { exported, signature: header(node), shape: node.text, ...where });
        for (const child of node.childForFieldName("body")?.namedChildren ?? []) if (child) visit(child, join(container, name), exported, true);
        return;
      }
      case "impl_item": {
        const type = typeName(node.childForFieldName("type")?.text ?? "?");
        const trait = node.childForFieldName("trait");
        for (const child of node.childForFieldName("body")?.namedChildren ?? []) {
          // Methods of a trait impl are as public as the trait; others need their own `pub`.
          if (child) visit(child, join(container, type), trait ? true : undefined, true);
        }
        return;
      }
      case "type_item":
        out.add(node, name, "type", { exported, signature: node.text, ...where });
        return;
      case "const_item":
      case "static_item":
        out.add(node, name, "const", { exported, signature: header(node, "value").replace(/=\s*$/, ""), ...where });
        return;
      case "mod_item": {
        out.add(node, name, "module", { exported, signature: header(node), ...where });
        for (const child of node.childForFieldName("body")?.namedChildren ?? []) if (child) visit(child, join(container, name));
        return;
      }
      case "macro_definition":
        out.add(node, name, "macro", { exported: true, signature: `macro_rules! ${name}`, ...where });
        return;
      case "use_declaration": {
        const argument = node.childForFieldName("argument")?.text ?? "";
        const names = [...argument.matchAll(/([A-Za-z_]\w*)\s*(?=[,}]|$)/g)].map((match) => match[1]!).filter((n) => n !== "self");
        out.imports.push({ source: argument.replace(/\s+/g, ""), names, line: node.startPosition.row + 1, reexport: pub(node) });
        return;
      }
    }
  };
  for (const child of root.namedChildren) if (child) visit(child, undefined);
}

// ── References ────────────────────────────────────────────────────────────

const IDENTIFIERS: Record<Grammar, ReadonlySet<string>> = {
  typescript: new Set(["identifier", "type_identifier", "property_identifier", "shorthand_property_identifier"]),
  tsx: new Set(["identifier", "type_identifier", "property_identifier", "shorthand_property_identifier"]),
  python: new Set(["identifier"]),
  go: new Set(["identifier", "type_identifier", "field_identifier"]),
  rust: new Set(["identifier", "type_identifier", "field_identifier"]),
};

/** Node type to the fields whose child is the thing called. */
const CALLS: Record<string, ReadonlyArray<string>> = {
  call_expression: ["function"],
  new_expression: ["constructor"],
  call: ["function"],
  macro_invocation: ["macro"],
  jsx_opening_element: ["name"],
  jsx_self_closing_element: ["name"],
  composite_literal: ["type"],
  struct_expression: ["name"],
  decorator: [],
};
/** Member access node type to the field that holds the member's name. */
const MEMBERS: Record<string, string> = {
  member_expression: "property",
  attribute: "attribute",
  selector_expression: "field",
  field_expression: "field",
  scoped_identifier: "name",
  generic_type: "type",
};

function collectRefs(cursor: TreeCursor, grammar: Grammar): CodeRef[] {
  const identifiers = IDENTIFIERS[grammar];
  const refs: CodeRef[] = [];
  const seen = new Map<string, CodeRef>();
  // The path from the root: each entry is a node type and the field it sits in.
  const stack: Array<{ type: string; field: string | null }> = [];
  for (;;) {
    const type = cursor.nodeType;
    const field = cursor.currentFieldName;
    if (identifiers.has(type)) {
      const name = cursor.nodeText;
      if (name.length > 1) {
        const line = cursor.startPosition.row + 1;
        const parent = stack[stack.length - 1];
        const grand = stack[stack.length - 2];
        const called = (parent && CALLS[parent.type]?.includes(field ?? ""))
          || (parent && MEMBERS[parent.type] === field && grand && CALLS[grand.type]?.includes(parent.field ?? ""))
          || parent?.type === "decorator";
        const key = `${name}:${line}`;
        const existing = seen.get(key);
        if (!existing) {
          const ref = { name, line, call: Boolean(called) };
          seen.set(key, ref);
          refs.push(ref);
        } else if (called) {
          existing.call = true;
        }
      }
    }
    // Strings and comments hold no references.
    if (!/comment|string_fragment|string_content|template_string/.test(type) && cursor.gotoFirstChild()) {
      stack.push({ type, field });
      continue;
    }
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) return refs;
      stack.pop();
    }
  }
}

function collectErrors(root: Node): SyntaxError[] {
  if (!root.hasError) return [];
  const errors: SyntaxError[] = [];
  const visit = (node: Node) => {
    if (errors.length >= 20) return;
    if (node.isMissing) {
      errors.push({ line: node.startPosition.row + 1, column: node.startPosition.column + 1, message: `missing ${node.type}` });
      return;
    }
    if (node.isError) {
      const text = collapse(node.text, 60);
      errors.push({ line: node.startPosition.row + 1, column: node.startPosition.column + 1, message: `syntax error near ${JSON.stringify(text)}` });
      return;
    }
    if (!node.hasError) return;
    for (const child of node.children) if (child) visit(child);
  };
  visit(root);
  return errors;
}

/**
 * Parse one file. Undefined when its language is not one this module knows
 * or it is too large to be worth an outline.
 */
export async function parseSource(path: string, text: string): Promise<ParsedFile | undefined> {
  const language = languageOf(path);
  if (!language || text.length > MAX_PARSE_BYTES || text.includes("\u0000")) return undefined;
  const lang = await grammar(language.grammar);
  const { parser } = await load();
  // One parser is shared: parse and extraction below are synchronous, so calls cannot interleave.
  parser.setLanguage(lang);
  const tree = parser.parse(text);
  if (!tree) return undefined;
  try {
    const out = new Collector();
    const root = tree.rootNode;
    switch (language.grammar) {
      case "typescript": case "tsx": extractTs(root, out); break;
      case "python": extractPython(root, out); break;
      case "go": extractGo(root, out); break;
      case "rust": extractRust(root, out); break;
    }
    const lines = text.split("\n").length;
    // A minified file is one enormous line: its outline may help, its identifiers would not.
    const minified = lines < 5 && text.length > 20_000;
    const cursor = tree.walk();
    const refs = minified ? [] : collectRefs(cursor, language.grammar);
    cursor.delete();
    return { language: language.language, lines, symbols: out.symbols, imports: out.imports, refs, errors: collectErrors(root), ...(out.aliases.length ? { aliases: out.aliases } : {}) };
  } finally {
    tree.delete();
  }
}
