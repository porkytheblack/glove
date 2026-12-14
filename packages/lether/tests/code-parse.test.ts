import assert from "node:assert/strict";
import test from "node:test";
import { qualified } from "../src/code/code-index.js";
import { signatureChanges } from "../src/code/impact.js";
import { parseSource, type ParsedFile } from "../src/code/parse.js";

const names = (parsed: ParsedFile | undefined) => parsed!.symbols.map((symbol) => `${symbol.kind} ${qualified(symbol)}${symbol.exported ? " +" : ""} @${symbol.line}-${symbol.endLine}`);

test("TypeScript: classes, methods, functions, exported consts, interfaces, types, enums, imports and re-exports", async () => {
  const parsed = await parseSource("src/service.ts", [
    "import { a, b as c } from \"./x.js\";",
    "import * as ns from \"node:path\";",
    "import def from \"z\";",
    "export * from \"./all.js\";",
    "export { q, r as s } from \"./qr.js\";",
    "/** Refunds. */",
    "export class RefundService extends Base {",
    "  private secret = 1;",
    "  #hidden() {}",
    "  /** Make one. */",
    "  async create(input: Input): Promise<Refund> {",
    "    return this.db.insert(input);",
    "  }",
    "}",
    "export const make = (a: number): string => String(a);",
    "export const LIMIT = 10;",
    "export interface Shape { a: number; m(x: string): void }",
    "export type Alias = { x: 1 };",
    "export enum Color { Red, Green }",
    "export default function main() { new RefundService(db).create({}); }",
    "function local() {}",
    "function hidden() {}",
    "export { local };",
    "export abstract class Base { abstract run(): void }",
    "export function over(a: string): void;",
    "export function over(a: number): void;",
    "export function over(a: unknown) {}",
    "",
  ].join("\n"));
  assert.ok(parsed);
  const outline = names(parsed);
  for (const expected of [
    "class RefundService + @7-14", "property RefundService.secret @8-8", "method RefundService.#hidden @9-9",
    "method RefundService.create + @11-13", "function make + @15-15", "const LIMIT + @16-16",
    "interface Shape + @17-17", "method Shape.m + @17-17", "type Alias + @18-18", "enum Color + @19-19",
    "function main + @20-20", "function local + @21-21", "function hidden @22-22", "class Base + @24-24", "method Base.run + @24-24",
  ]) assert.ok(outline.includes(expected), `${expected} in\n${outline.join("\n")}`);
  assert.equal(outline.filter((entry) => entry.startsWith("function over +")).length, 3, "overloads are kept");
  const create = parsed.symbols.find((symbol) => symbol.name === "create")!;
  assert.equal(create.signature, "async create(input: Input): Promise<Refund>");
  assert.equal(create.doc, "Make one.");
  assert.equal(parsed.symbols.find((symbol) => symbol.name === "RefundService")!.doc, "Refunds.");
  assert.equal(parsed.symbols.find((symbol) => symbol.name === "make")!.signature, "const make = (a: number): string =>");
  assert.deepEqual(parsed.imports.map((row) => `${row.reexport ? "re " : ""}${row.source} [${row.names.join(",")}]`), [
    "./x.js [a,b]", "node:path [*]", "z [def]", "re ./all.js [*]", "re ./qr.js [q,r]",
  ]);
  const calls = parsed.refs.filter((ref) => ref.call).map((ref) => `${ref.name}@${ref.line}`);
  assert.ok(calls.includes("insert@12") && calls.includes("RefundService@20") && calls.includes("create@20"), calls.join(" "));
  assert.ok(parsed.refs.some((ref) => ref.name === "Input" && !ref.call), "type references are recorded too");
  assert.deepEqual(parsed.errors, []);
});

test("TSX and JavaScript: components, require and module.exports", async () => {
  const tsx = await parseSource("app.tsx", "import React from \"react\";\nexport const App = () => <Panel title=\"x\"><Child /></Panel>;\nexport function Panel(props: { title: string }) { return <div>{props.title}</div>; }\n");
  assert.deepEqual(names(tsx), ["function App + @2-2", "function Panel + @3-3"]);
  assert.ok(tsx!.refs.some((ref) => ref.name === "Panel" && ref.call && ref.line === 2), "a JSX element is a use of the component");
  const js = await parseSource("lib.cjs", "const { validate } = require(\"./util.js\");\nconst path = require(\"node:path\");\nclass Store { get(key) { return key; } }\nmodule.exports = { Store };\n");
  assert.deepEqual(js!.imports.map((row) => `${row.source} [${row.names.join(",")}]`), ["./util.js [validate]", "node:path [path]"]);
  assert.deepEqual(names(js), ["class Store @3-3", "method Store.get @3-3"]);
  assert.equal(js!.language, "javascript");
});

test("Python: classes, methods, decorators, docstrings, imports and privacy by underscore", async () => {
  const parsed = await parseSource("svc/refunds.py", [
    "import os",
    "from .models import Refund, Item as I",
    "from ..core import *",
    "",
    "class Service(Base):",
    "    \"\"\"Handles refunds.\"\"\"",
    "    limit: int = 3",
    "    def __init__(self, db):",
    "        self.db = db",
    "    @property",
    "    def name(self) -> str:",
    "        return \"x\"",
    "    def _private(self):",
    "        pass",
    "",
    "async def create(x, y=1) -> Refund:",
    "    return Service(x).run()",
    "",
    "MAX = 3",
    "_cache = {}",
    "",
  ].join("\n"));
  assert.deepEqual(names(parsed), [
    "class Service + @5-14", "property Service.limit + @7-7", "method Service.__init__ + @8-9", "method Service.name + @10-12",
    "method Service._private @13-14", "function create + @16-17", "const MAX + @19-19", "variable _cache @20-20",
  ]);
  assert.equal(parsed!.symbols[0]!.doc, "Handles refunds.");
  assert.equal(parsed!.symbols.find((symbol) => symbol.name === "create")!.signature, "async def create(x, y=1) -> Refund");
  assert.deepEqual(parsed!.imports.map((row) => `${row.source} [${row.names.join(",")}]`), ["os []", ".models [Refund,Item]", "..core [*]"]);
  assert.ok(parsed!.refs.some((ref) => ref.name === "Service" && ref.call && ref.line === 17));
});

test("Go: structs, interfaces, methods with receivers, functions, constants and imports", async () => {
  const parsed = await parseSource("server/server.go", [
    "package server",
    "",
    "import (",
    "\t\"fmt\"",
    "\tstr \"strings\"",
    ")",
    "",
    "// Server serves.",
    "type Server struct {",
    "\tAddr string",
    "\tport int",
    "}",
    "",
    "type Handler interface {",
    "\tServe(x int) error",
    "}",
    "",
    "func (s *Server) Start() error {",
    "\tfmt.Println(str.ToUpper(s.Addr))",
    "\treturn nil",
    "}",
    "",
    "func newServer() *Server { return &Server{} }",
    "",
    "const Version = \"1\"",
    "",
  ].join("\n"));
  assert.deepEqual(names(parsed), [
    "struct Server + @9-12", "property Server.Addr + @10-10", "property Server.port @11-11",
    "interface Handler + @14-16", "method Handler.Serve + @15-15", "method Server.Start + @18-21",
    "function newServer @23-23", "const Version + @25-25",
  ]);
  assert.equal(parsed!.symbols[0]!.doc, "Server serves.");
  assert.equal(parsed!.symbols.find((symbol) => symbol.name === "Start")!.signature, "func (s *Server) Start() error");
  assert.deepEqual(parsed!.imports.map((row) => row.source), ["fmt", "strings"]);
  assert.ok(parsed!.refs.some((ref) => ref.name === "ToUpper" && ref.call));
});

test("Rust: structs, traits, impls, functions, modules, visibility and use", async () => {
  const parsed = await parseSource("src/geo.rs", [
    "use std::collections::{HashMap, HashSet};",
    "use crate::util::helper;",
    "",
    "/// A point.",
    "pub struct Point { pub x: i32, y: i32 }",
    "",
    "pub trait Shape { fn area(&self) -> f64; }",
    "",
    "impl Shape for Point {",
    "    fn area(&self) -> f64 { helper(1) }",
    "}",
    "",
    "impl Point {",
    "    pub fn new(x: i32) -> Self { Point { x, y: 0 } }",
    "    fn secret(&self) {}",
    "}",
    "",
    "pub mod inner { pub fn deep() {} }",
    "const MAX: u32 = 3;",
    "",
  ].join("\n"));
  assert.deepEqual(names(parsed), [
    "struct Point + @5-5", "property Point.x + @5-5", "property Point.y @5-5", "trait Shape + @7-7", "method Shape.area + @7-7",
    "method Point.area + @10-10", "method Point.new + @14-14", "method Point.secret @15-15",
    "module inner + @18-18", "function inner.deep + @18-18", "const MAX @19-19",
  ]);
  assert.equal(parsed!.symbols[0]!.doc, "A point.");
  assert.deepEqual(parsed!.imports.map((row) => `${row.source} [${row.names.join(",")}]`), ["std::collections::{HashMap,HashSet} [HashMap,HashSet]", "crate::util::helper [helper]"]);
});

test("syntax errors are reported with a line, and unknown files are not parsed", async () => {
  const broken = await parseSource("bad.ts", "export function f( {\n  return 1\n");
  assert.ok(broken!.errors.length >= 1);
  assert.equal(broken!.errors[0]!.line, 1);
  assert.equal(await parseSource("README.md", "# hi"), undefined);
  assert.equal(await parseSource("big.ts", "x".repeat(1_100_000)), undefined);
});

test("signature changes: changed and removed exported symbols, not bodies, private members or additions", async () => {
  const before = await parseSource("a.ts", "export function createRefund(id: string) { return 1; }\nexport class S { run(a: number) {} private x(a: number) {} }\nexport const gone = 1;\nfunction local(a: number) {}\n");
  const after = await parseSource("a.ts", "export function createRefund(id: string, amount: number) { return 2; }\nexport class S { run(a: number) { return a; } private x(b: string) {} }\nfunction local(b: string) {}\nexport function added() {}\n");
  assert.deepEqual(signatureChanges(before!.symbols, after!.symbols).map((change) => `${change.change} ${change.symbol}`), ["changed createRefund", "removed gone"]);
  const body = await parseSource("a.ts", "export function createRefund(id: string) { return 99; }\nexport class S { run(a: number) { console.log(a); } private x(a: number) {} }\nexport const gone = 1;\n");
  assert.deepEqual(signatureChanges(before!.symbols, body!.symbols), []);
});
