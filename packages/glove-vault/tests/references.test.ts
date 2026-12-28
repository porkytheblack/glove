import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkMarks, markAt, markSchema, valueAt, type Marks } from "../src/marks.js";
import { mapReferences, readArguments } from "../src/references.js";

const mark = (kinds: ReadonlyArray<"secret" | "login" | "card" | "key"> = ["secret"], destination = "url") => ({ version: "0.1", kinds, destination }) as const;
const HTTP: Marks = { headers: mark(), body: mark() };

const read = (args: unknown, marks: Marks = HTTP) => {
  const outcome = readArguments(args, marks);
  assert.ok(outcome.ok, outcome.ok ? "" : outcome.message);
  return outcome;
};
const refused = (args: unknown, marks: Marks = HTTP) => {
  const outcome = readArguments(args, marks);
  assert.equal(outcome.ok, false);
  return outcome as Extract<typeof outcome, { ok: false }>;
};

describe("reading references", () => {
  it("reads the object form in place of a whole argument, at any depth", () => {
    const { args, references } = read({ url: "https://x.example", headers: { "x-key": { $vault: "vlt_8Q2F" } }, body: { a: [{ b: { $vault: "vlt_3MZX", field: "password" } }] } });
    assert.deepEqual(references.map(({ item, field, path }) => ({ item, field, path })), [
      { item: "vlt_8Q2F", field: undefined, path: ["headers", "x-key"] },
      { item: "vlt_3MZX", field: "password", path: ["body", "a", 0, "b"] },
    ]);
    assert.deepEqual(args, { url: "https://x.example", headers: { "x-key": { $vault: "vlt_8Q2F" } }, body: { a: [{ b: { $vault: "vlt_3MZX", field: "password" } }] } });
  });

  it("reads the text form inside a longer text", () => {
    const { references, args } = read({ headers: { authorization: { $vaultText: ["Bearer ", { $vault: "vlt_3MZX" }] } } });
    assert.deepEqual(references.map((entry) => [entry.item, entry.path]), [["vlt_3MZX", ["headers", "authorization"]]]);
    assert.deepEqual(args, { headers: { authorization: { $vaultText: ["Bearer ", { $vault: "vlt_3MZX" }] } } });
    assert.equal(read({ body: { $vaultText: [{ $vault: "vlt_1" }, ":", { $vault: "vlt_2", field: "totp" }] } }).references.length, 2);
  });

  it("turns the URI form into the object form where the tool takes one", () => {
    const { args } = read({ headers: { a: "vault://vlt_8Q2F/password", b: "vault://vlt_8Q2F", c: { $vaultText: ["x", "vault://vlt_8Q2F/totp"] } } });
    assert.deepEqual(args, {
      headers: { a: { $vault: "vlt_8Q2F", field: "password" }, b: { $vault: "vlt_8Q2F" }, c: { $vaultText: ["x", { $vault: "vlt_8Q2F", field: "totp" }] } },
    });
  });

  it("refuses an object with any unknown key, and says which", () => {
    for (const extra of [{ fields: "password" }, { Field: "x" }, { field: "password", note: 1 }, { $vaultText: [] }, { __proto__: null, toString: 1 }]) {
      const outcome = refused({ headers: { a: { $vault: "vlt_8Q2F", ...extra } } });
      assert.equal(outcome.code, "malformed");
      assert.match(outcome.message, /name it can't have/);
    }
    // The same mistake in a place that takes no reference is still a mistake in the reference.
    assert.equal(refused({ url: { $vault: "vlt_8Q2F", extra: true } }).code, "malformed");
  });

  it("refuses references that aren't written exactly right", () => {
    const wrong: unknown[] = [
      { $vault: "8Q2F" }, { $vault: "vlt_" }, { $vault: "vlt_a:b" }, { $vault: "vlt_a/b" }, { $vault: 5 }, { $vault: null }, { $vault: { $vault: "vlt_1" } }, { $vault: ["vlt_1"] },
      { $vault: "vlt_1", field: "" }, { $vault: "vlt_1", field: "pass word" }, { $vault: "vlt_1", field: 3 }, { $vault: "vlt_1", field: null }, { $vault: "vlt_1", field: "a:b" },
      { $vaultText: "Bearer vlt_1" }, { $vaultText: [] }, { $vaultText: ["Bearer "] }, { $vaultText: ["a", 5] }, { $vaultText: ["a", { x: 1 }] },
      { $vaultText: ["a", { $vault: "vlt_1" }], note: "x" }, { $vaultText: ["a", { $vaultText: [{ $vault: "vlt_1" }] }] }, { $vaultText: { $vault: "vlt_1" } },
      "vault://vlt_1/", "vault://vlt_1/pass word", "vault://other", "vault://", "VAULT://vlt_1", "vault:vlt_1", "vault://vlt_1/password?x=1", "vault://vlt_1/a/b",
      "Bearer vault://vlt_1", 'x "$vault": "vlt_1"', '{"password": {"$vault": "vlt_1"}}', '{"a": {"$vaultText" : []}}',
    ];
    for (const value of wrong) assert.equal(refused({ headers: { a: value } }).code, "malformed", JSON.stringify(value));
  });

  it("refuses a reference anywhere the tool didn't mark, in every form, and names the item", () => {
    for (const value of [{ $vault: "vlt_8Q2F" }, { $vaultText: ["a ", { $vault: "vlt_8Q2F" }] }, "vault://vlt_8Q2F/password"]) {
      const outcome = refused({ url: value });
      assert.equal(outcome.code, "not_accepted");
      assert.equal(outcome.item, "vlt_8Q2F");
      assert.equal(refused({ q: [{ deep: value }] }, {}).code, "not_accepted");
      assert.equal(refused(value, {}).code, "not_accepted");
    }
    assert.equal(refused({ headers: { "vault://vlt_8Q2F": "x" } }).code, "not_accepted");
  });

  it("leaves text that only mentions a reference alone outside a marked place", () => {
    const args = { url: "https://x.example/?q=vault://vlt_8Q2F", note: "I used vault://vlt_8Q2F/password", other: { vault: "vlt_8Q2F" }, json: '{"$vault": "vlt_8Q2F"}' };
    const outcome = read(args);
    assert.deepEqual(outcome.args, args);
    assert.equal(outcome.references.length, 0);
  });

  it("keeps an argument called __proto__ an argument, and stops at absurd depth", () => {
    const args = JSON.parse('{"headers": {"__proto__": {"$vault": "vlt_1"}}}') as unknown;
    assert.equal(read(args).references.length, 1);
    assert.equal(Object.getPrototypeOf((read(args).args as { headers: object }).headers), Object.prototype);
    let deep: unknown = "x";
    for (let i = 0; i < 5000; i++) deep = [deep];
    assert.equal(refused({ headers: deep }).code, "malformed");
  });

  it("copies arguments with something else in place of each reference", () => {
    const { args } = read({ url: "u", headers: { a: { $vault: "vlt_1" }, b: { $vaultText: ["Bearer ", { $vault: "vlt_2", field: "value" }] } } });
    const filled = mapReferences(args, (parts) => parts.map((part) => typeof part === "string" ? part : `<${part.item}/${part.field ?? "main"}>`).join(""));
    assert.deepEqual(filled, { url: "u", headers: { a: "<vlt_1/main>", b: "Bearer <vlt_2/value>" } });
  });
});

describe("marks", () => {
  it("covers everything below its path, takes the closest mark, and lets * stand for one name", () => {
    const marks: Marks = { "a.*.token": mark(["secret"], "one"), "a.b": mark(["login"], "two"), a: mark(["secret"], "three") };
    assert.equal(markAt(marks, ["a", "x", "token"])?.destination, "one");
    assert.equal(markAt(marks, ["a", 0, "token", "deep"])?.destination, "one");
    assert.equal(markAt(marks, ["a", "b", "c"])?.destination, "two");
    assert.equal(markAt(marks, ["a", "z"])?.destination, "three");
    assert.equal(markAt(marks, ["b"]), undefined);
    assert.equal(markAt(marks, []), undefined);
  });

  it("refuses marks that could not mean what they say", () => {
    for (const marks of [
      null, [], { "": mark() }, { "a..b": mark() }, { a: { ...mark(), version: "0.2" } }, { a: { ...mark(), kinds: [] } }, { a: { ...mark(), kinds: ["pin"] } },
      { a: { ...mark(), destination: "" } }, { a: mark(["key", "secret"]) }, { a: "url" },
    ]) assert.throws(() => checkMarks(marks), { code: "malformed" }, JSON.stringify(marks));
    checkMarks(HTTP);
  });

  it("finds values by path, and only an object's own", () => {
    assert.equal(valueAt({ a: [{ b: "x" }] }, "a.0.b"), "x");
    assert.equal(valueAt({ a: 1 }, "a.b"), undefined);
    assert.equal(valueAt({}, "constructor"), undefined);
    assert.equal(valueAt([1], "length"), undefined);
  });

  it("writes x-vault into the schema the model sees, and lets a reference stand for a text", () => {
    const schema = {
      type: "object",
      properties: {
        url: { type: "string" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        items: { type: "array", items: { type: "object", properties: { token: { type: "string", description: "The token" } } } },
      },
    };
    const marked = markSchema(schema, { headers: mark(), "items.*.token": mark(["secret"], "tool") }) as {
      properties: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(marked.properties.headers!["x-vault"], { version: "0.1", kinds: ["secret"], destination: "url" });
    assert.ok(Array.isArray((marked.properties.headers!.additionalProperties as { anyOf: unknown[] }).anyOf));
    const token = ((marked.properties.items!.items as { properties: { token: Record<string, unknown> } }).properties.token);
    assert.deepEqual(token["x-vault"], { version: "0.1", kinds: ["secret"], destination: "tool" });
    assert.equal(token.description, "The token");
    assert.deepEqual(marked.properties.url, { type: "string" });
    assert.deepEqual(schema.properties.headers, { type: "object", additionalProperties: { type: "string" } }, "the original is left alone");
    assert.throws(() => markSchema(schema, { nothing: mark() }), /no argument at "nothing"/);
    // Some model providers refuse property names with a dollar sign.
    assert.doesNotMatch(JSON.stringify(marked).replace(/"description":"(?:[^"\\]|\\.)*"/g, ""), /\$vault/);
  });
});
