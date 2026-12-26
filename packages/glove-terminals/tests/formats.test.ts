import assert from "node:assert/strict";
import { test } from "node:test";
import { SourceError, dataSource, readPartialSource, readSource, type SourceFormat, type SourceNode } from "../src/formats";

const yaml = (text: string) => readSource(text, "yaml").data();
const json = (text: string) => readSource(text, "json").data();
const toml = (text: string) => readSource(text, "toml").data();
const xml = (text: string) => readSource(text, "xml").data();
const at = (node: SourceNode, ...path: Array<string | number>): SourceNode =>
  path.reduce<SourceNode>((from, step) => typeof step === "number" ? from.entries()![step]! : from.fields()!.get(step)!, node);
const refuses = (format: SourceFormat, text: string, problem: RegExp) =>
  assert.throws(() => { const node = readSource(text, format); node.data(); }, (error: unknown) => error instanceof SourceError && problem.test(error.message), text);

test("a value keeps the characters it was written with, and free data the type its format gives it", () => {
  const written = [
    [readSource("value: 4.50\nzero: 007\nno: no\ntime: 6:30\nyes: true\nnone:\n"), "yaml"],
    [readSource('{"value": 4.50, "zero": "007", "no": "no", "time": "6:30", "yes": true, "none": null}', "json"), "json"],
    [readSource('value = 4.50\nzero = "007"\nno = "no"\ntime = "6:30"\nyes = true', "toml"), "toml"],
    [readSource('<value>4.50</value><zero>"007"</zero><no>no</no><time>6:30</time><yes>true</yes>', "xml"), "xml"],
  ] as const;
  for (const [node, format] of written) {
    assert.equal(at(node, "value").text(), "4.50", format);
    assert.equal(at(node, "value").data(), 4.5, format);
    assert.equal(at(node, "no").data(), "no", format);
    assert.equal(at(node, "time").data(), "6:30", format);
    assert.equal(at(node, "yes").data(), true, format);
    assert.equal(at(node, "yes").text(), "true", format);
  }
  assert.equal(at(written[0][0], "zero").text(), "007");
  assert.equal(at(written[0][0], "none").nothing, true);
  assert.equal(at(written[0][0], "none").text(), undefined);
});

test("a number too long to hold exactly keeps its digits", () => {
  for (const data of [yaml("id: 12345678901234567890"), json('{"id": 12345678901234567890}'), toml("id = 12345678901234567890")]) {
    assert.deepEqual(data, { id: "12345678901234567890" });
  }
  assert.deepEqual(yaml("a: 1e3\nb: .inf\nc: 0x1F\nd: -0.5"), { a: 1000, b: ".inf", c: 31, d: -0.5 });
});

test("YAML is 1.2, one document, and means only what it shows", () => {
  assert.deepEqual(yaml("a: |\n  one\n  two\nb: >\n  one\n  two\nc: {d: [1, x], e: \"KES 4,200\"}"), { a: "one\ntwo\n", b: "one two\n", c: { d: [1, "x"], e: "KES 4,200" } });
  assert.deepEqual(yaml("%YAML 1.2\n---\na: 1"), { a: 1 });
  assert.equal(yaml(""), null);
  refuses("yaml", "a: &x 1\nb: *x", /^Line 1: Anchors are not read/);
  refuses("yaml", "a: 1\nb: *x", /^Line 2: /);
  refuses("yaml", "a: 1\nb: !!str 5", /^Line 2: Tags are not read/);
  refuses("yaml", "base: {a: 1}\nb:\n  <<: {c: 2}", /^Line 3: Merge keys are not read/);
  refuses("yaml", "a: 1\na: 2", /^Line 2: The same field is given twice/);
  refuses("yaml", "a: 1\n---\nb: 2", /Only one document/);
  refuses("yaml", "%YAML 1.1\n---\na: no", /Only YAML 1\.2/);
  refuses("yaml", "title: {{$item.name}}", /needs quotes, as in "\{\{name\}\}"/);
  refuses("yaml", "a:\n  - b: 1\n   c: 2", /^Line \d+: /);
  refuses("yaml", `a: ${"[".repeat(5000)}`, /Nested|Line/);
});

test("JSON is RFC 8259, and the last of two fields with one name counts", () => {
  assert.deepEqual(json(' {"a": [1, -2.5e2, "\\u00e9\\n\\/", {}, []], "b": {"c": null}, "a": 2} '), { b: { c: null }, a: 2 });
  for (const text of ["{'a': 1}", '{"a": 1,}', "[1 2]", '{"a" 1}', "01", '"\t"', '"\\x"', "nul", "", "{} x", "[1,]", "+1", ".5", "1.", "NaN"]) refuses("json", text, /./);
  refuses("json", '{\n  "a": 1\n  "b": 2\n}', /^Line 3: Expected "," or "\}", found "\\"b\\": 2/);
  refuses("json", "[".repeat(5000), /Nested deeper/);
  // Against the engine's own reader.
  for (const value of [{ a: [0, 1.5, "x\"\\\u2028😀", [[]], { "": false }] }, [], "", 0, -0.001, null]) {
    assert.deepEqual(json(JSON.stringify(value)), value);
    assert.deepEqual(json(JSON.stringify(value, null, 2)), value);
  }
});

test("XML is fields, items and attributes, and nothing that stands for something else", () => {
  assert.deepEqual(xml(`<?xml version="1.0" encoding="UTF-8"?>
    <!-- a card -->
    <title>Fish &amp; chips &#x41;&lt;</title>
    <seats>2</seats>
    <tabs><item id="a" n="2" on="true"/><item><label><![CDATA[<b>]]></label></item></tabs>
    <state><listings>[{"id": "l1"}]</listings><selected>null</selected></state>`), {
    title: "Fish & chips A<", seats: 2, tabs: [{ id: "a", n: 2, on: true }, { label: "<b>" }], state: { listings: [{ id: "l1" }], selected: null },
  });
  assert.equal(at(readSource("<content>\n    one\n      two\n\n    three\n  </content>", "xml"), "content").text(), "one\n  two\n\nthree");
  assert.equal(at(readSource("<content>one\n    two\n    three</content>", "xml"), "content").text(), "one\ntwo\nthree");
  assert.deepEqual(at(readSource("<tabs/>", "xml"), "tabs").entries(), []);
  assert.deepEqual([...at(readSource("<state></state>", "xml"), "state").fields()!], []);
  assert.deepEqual(xml("<terminal><title>In a file</title></terminal>"), { title: "In a file" });
  assert.deepEqual([...at(readSource('<item id="a">Lost words</item>', "xml"), "item").fields()!.keys()], ["id", "(text)"]);
  refuses("xml", '<!DOCTYPE x [<!ENTITY a "b">]><title>&a;</title>', /document type/);
  refuses("xml", "<title>&a;</title>", /"&a;" is not an entity/);
  refuses("xml", "<title>Fish & chips</title>", /written &amp;/);
  refuses("xml", "<?php echo 1 ?><title>x</title>", /Processing instructions/);
  refuses("xml", "<title>a</title>\n<title>b</title>", /^Line 2: "title" is given twice/);
  refuses("xml", '<item id="a" id="b"/>', /"id" is given twice/);
  refuses("xml", '<item id="a"><id>b</id></item>', /"id" is given twice/);
  refuses("xml", "<tabs>\n<item></tabs>", /^Line 2: <\/tabs> closes nothing: <item> from line 2/);
  refuses("xml", "<title>a", /<title> is never closed/);
  refuses("xml", "a < b", /&lt;/);
  refuses("xml", "just words", /outside any element/);
  refuses("xml", "<item id=a/>", /name="value"/);
  refuses("xml", "<state><a>[1,</a></state>", /<a> holds data, which is written as JSON/);
  refuses("xml", "<a>".repeat(200), /Nested deeper/);
});

test("TOML is 1.0, with its rules for what may be written twice", () => {
  assert.deepEqual(toml(`# a comment
title = "TOML \\u00e9\\t\\"x\\"" # and another
'quoted key' = 'C:\\path'
"" = "empty"
a.b."c.d" = 1
long = """
one \\
   two
"three" ""\\""""
raw = '''
it's ''two'' '''
n = [1_000, +5, -0, 0xDEAD_beef, 0o17, 0b1_0, 3.14, -2e-3, 6.626e-34, inf, nan]
when = [1979-05-27T07:32:00Z, 1979-05-27 07:32:00.5-07:00, 1979-05-27T07:32:00, 1979-05-27, 07:32:00]
mixed = [
  { x = 1, y.z = [true, false] }, # one
  [], {},
]

[server.alpha]
ip = "10.0.0.1"
[server]
name = "s"

[[fruits]]
name = "apple"
[fruits.physical]
color = "red"
[[fruits.varieties]]
name = "red delicious"
[[fruits.varieties]]
name = "granny smith"
[[fruits]]
name = "banana"
`), {
    title: 'TOML é\t"x"', "quoted key": "C:\\path", "": "empty", a: { b: { "c.d": 1 } }, long: 'one two\n"three" """', raw: "it's ''two'' ",
    n: [1000, 5, 0, 0xdeadbeef, 15, 2, 3.14, -0.002, 6.626e-34, "inf", "nan"],
    when: ["1979-05-27T07:32:00Z", "1979-05-27 07:32:00.5-07:00", "1979-05-27T07:32:00", "1979-05-27", "07:32:00"],
    mixed: [{ x: 1, y: { z: [true, false] } }, [], {}],
    server: { alpha: { ip: "10.0.0.1" }, name: "s" },
    fruits: [{ name: "apple", physical: { color: "red" }, varieties: [{ name: "red delicious" }, { name: "granny smith" }] }, { name: "banana" }],
  });
  refuses("toml", "a = 1\na = 2", /^Line 2: "a" is given twice/);
  refuses("toml", "a = no", /"no" is not a value\. Text needs quotes/);
});

test("a description that is still being written gives what is complete of it", () => {
  const steps = (format: SourceFormat, text: string) => {
    const seen: unknown[] = [];
    let last = "";
    for (let end = 0; end <= text.length; end++) {
      const data = readPartialSource(text.slice(0, end), format)?.data();
      if (data !== undefined && JSON.stringify(data) !== last) { last = JSON.stringify(data); seen.push(data); }
    }
    return seen;
  };
  assert.deepEqual(steps("yaml", "title: Which\ntabs:\n  - id: a\n    label: One\n"), [null, { title: "Which" }, { title: "Which", tabs: null }, { title: "Which", tabs: [{ id: "a" }] }, { title: "Which", tabs: [{ id: "a", label: "One" }] }]);
  assert.deepEqual(steps("json", '{\n"title": "Which",\n"tabs": [\n{"id": "a",\n"label": "One"\n}]\n}\n'), [{}, { title: "Which" }, { title: "Which", tabs: [] }, { title: "Which", tabs: [{ id: "a" }] }, { title: "Which", tabs: [{ id: "a", label: "One" }] }]);
  assert.deepEqual(steps("xml", '<title>Which</title>\n<tabs>\n<item id="a">\n<label>One\nand more</label>\n</item>\n</tabs>\n'), ["", { title: "Which" }, { title: "Which", tabs: [{ id: "a" }] }, { title: "Which", tabs: [{ id: "a", label: "One\nand more" }] }]);
  assert.deepEqual(steps("toml", 'title = "Which"\nlist = [\n1,\n2]\n[[tabs]]\nid = "a"\n'), [{}, { title: "Which" }, { title: "Which", list: [1, 2] }, { title: "Which", list: [1, 2], tabs: [{}] }, { title: "Which", list: [1, 2], tabs: [{ id: "a" }] }]);
});

test("data that is already parsed reads the same way", () => {
  const node = dataSource({ value: 4.5, on: true, none: null, gone: undefined, list: [1, "2"] });
  assert.equal(at(node, "value").text(), "4.5");
  assert.equal(at(node, "none").nothing, true);
  assert.deepEqual([...node.fields()!.keys()], ["value", "on", "none", "list"]);
  assert.deepEqual(node.data(), { value: 4.5, on: true, none: null, list: [1, "2"] });
  assert.equal(Object.getPrototypeOf(readSource('{"__proto__": {"admin": true}}', "json").data()), Object.prototype);
});
