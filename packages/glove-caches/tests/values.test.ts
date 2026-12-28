import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CacheFieldType } from "../src/index.js";
import { convertExactly, copyJson, fitField, fitType, sameValue, show } from "../src/values.js";

/** The value a type keeps for each of these. */
function keeps(type: CacheFieldType, ...cases: ReadonlyArray<readonly [given: unknown, kept: unknown]>): void {
  for (const [given, kept] of cases) assert.deepEqual(fitType(type, given), { value: kept }, `${type} ${String(JSON.stringify(given))}`);
}

function refuses(type: CacheFieldType, says: RegExp, ...values: unknown[]): void {
  for (const value of values) assert.match(fitType(type, value).problem ?? `took ${show(value)}`, says, `${type} ${show(value)}`);
}

describe("what a field keeps", () => {
  it("text: text as it is, and a number or a yes and no as text", () => {
    keeps("text", ["", ""], [" INV-204 ", " INV-204 "], ["KES 5", "KES 5"], [204, "204"], [4.5, "4.5"], [-0.25, "-0.25"], [true, "true"], [false, "false"]);
    refuses("text", /^Give text\. This is /, null, undefined, {}, [], ["a"], new Date(), NaN, Infinity, () => 1, Symbol("s"), 5n);
  });

  it("number: a number, and text that is exactly a number in JSON", () => {
    keeps("number", [4200, 4200], [4.5, 4.5], [0, 0], [-0, 0], [-1.5, -1.5], ["4200", 4200], ["4.50", 4.5], ["-3", -3], ["0", 0], ["-0", 0], ["-0.0", 0], ["1e3", 1000], ["2.5E-1", 0.25], [1e300, 1e300]);
    refuses("number", /^Give a number, such as 42\.5\. This is /,
      "", " ", "abc", "4,200", "KES 4200", " 42", "42 ", "+42", "042", ".5", "5.", "0x10", "1e999", "NaN", "Infinity", "1_000", "٤٢", "42\n", NaN, Infinity, -Infinity, true, false, null, {}, [42], new Date(), 5n);
  });

  it("integer: the same, when it is whole", () => {
    keeps("integer", [42, 42], [-42, -42], ["42", 42], ["42.0", 42], ["4.2e1", 42], [42.0, 42], ["0", 0], ["9007199254740991", 9007199254740991]);
    refuses("integer", /^Give a whole number, such as 42\. This is /, 4.5, "4.5", "42.10", "4e-1", "", "x", true, null, {}, NaN);
  });

  it("a whole number that a number can't hold is refused, and not changed quietly", () => {
    refuses("integer", /has more digits than a number can keep\. Keep it in a text field\.$/, "9007199254740993", 9007199254740992, "123456789012345678901234567890", 1e300);
    refuses("number", /has more digits than a number can keep/, "9007199254740993", "123456789012345678901234567890");
    // The far decimals of a measurement are rounded, as in JSON.
    keeps("number", ["0.1234567890123456789", 0.12345678901234568], ["100000000000000000000", 1e20]);
  });

  it("boolean: true or false, also as text", () => {
    keeps("boolean", [true, true], [false, false], ["true", true], ["false", false]);
    refuses("boolean", /^Give true or false\. This is /, 1, 0, "yes", "no", "TRUE", "True", " true", "1", "", null, {}, []);
  });

  it("date: a day that there is", () => {
    keeps("date", ["2026-12-26", "2026-12-26"], ["2028-02-29", "2028-02-29"], ["0001-01-01", "0001-01-01"], ["9999-12-31", "9999-12-31"]);
    refuses("date", /^Give a day as YYYY-MM-DD, such as 2026-12-26\. This is /,
      "2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00", "26-12-2026", "2026-1-2", "2026/12/26", "20261226", "2026-12-26T00:00:00Z", " 2026-12-26", "2026-12-26\n", "tomorrow", "", 20261226, new Date(), null);
  });

  it("timestamp: a moment with its zone, kept in UTC", () => {
    keeps("timestamp",
      ["2026-12-26T09:12:00Z", "2026-12-26T09:12:00Z"], ["2026-12-26T12:12:00+03:00", "2026-12-26T09:12:00Z"], ["2026-12-25T23:12:00-10:00", "2026-12-26T09:12:00Z"],
      ["2026-12-26t09:12:00z", "2026-12-26T09:12:00Z"], ["2026-12-26T09:12:00.5Z", "2026-12-26T09:12:00.500Z"], ["2026-12-26T09:12:00.000Z", "2026-12-26T09:12:00Z"],
      ["2026-12-26T09:12:00.1239999Z", "2026-12-26T09:12:00.123Z"], ["2026-12-31T23:30:00-01:00", "2027-01-01T00:30:00Z"], ["2026-12-26T05:42:00+05:30", "2026-12-26T00:12:00Z"],
      [new Date("2026-12-26T09:12:00Z"), "2026-12-26T09:12:00Z"],
    );
    refuses("timestamp", /^Give a moment with its zone, such as 2026-12-26T09:12:00Z\. This is /,
      "2026-12-26T09:12:00", "2026-12-26 09:12:00Z", "2026-12-26T09:12Z", "2026-12-26", "2026-02-30T09:12:00Z", "2026-12-26T24:00:00Z", "2026-12-26T09:60:00Z", "2026-12-26T09:12:60Z",
      "2026-12-26T09:12:00+0300", "2026-12-26T09:12:00+24:00", "2026-12-26T09:12:00+03", "0000-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00", " 2026-12-26T09:12:00Z", "now", 1766740320, new Date(NaN), null, "");
  });

  it("json: whatever JSON can say, as a copy of its own", () => {
    const value = { a: [1, "two", null, { b: true }], "": -0 };
    const { value: kept } = fitType("json", value);
    assert.deepEqual(kept, { a: [1, "two", null, { b: true }], "": 0 });
    value.a.push("later");
    assert.equal((kept as { a: unknown[] }).a.length, 4);
    keeps("json", ["text", "text"], [0, 0], [false, false], [[], []], [{ gone: undefined }, {}], [[undefined], [null]], [new Date("2026-12-26T09:12:00Z"), "2026-12-26T09:12:00.000Z"], [new URL("https://example.com/"), "https://example.com/"]);
    // eslint-disable-next-line no-sparse-arrays
    keeps("json", [[1, , 2], [1, null, 2]]);
  });

  it("json: what JSON can't say is refused, and not left out", () => {
    refuses("json", /^JSON has no value for /, NaN, Infinity, () => 1, Symbol("s"), 5n, { deep: [{ f: () => 1 }] }, new Map([["a", 1]]), new Set([1]), /x/);
    const circle: Record<string, unknown> = {};
    circle.self = circle;
    refuses("json", /^This is more than 100 levels deep\.$/, circle);
    let deep: unknown = 1;
    for (let level = 0; level < 100; level++) deep = [deep];
    assert.equal(fitType("json", deep).problem, undefined);
    refuses("json", /more than 100 levels/, [deep]);
  });

  it("json: a name that looks like something else stays a name", () => {
    const { value } = fitType("json", JSON.parse('{"__proto__":{"admin":true},"constructor":1}'));
    assert.equal(JSON.stringify(value), '{"__proto__":{"admin":true},"constructor":1}');
    assert.equal((value as { admin?: unknown }).admin, undefined);
    assert.equal(({} as { admin?: unknown }).admin, undefined);
    assert.notEqual(copyJson(value), value);
  });
});

describe("a field", () => {
  it("may be empty only when it is optional", () => {
    assert.deepEqual(fitField({ type: "date", optional: true }, null), { value: null });
    assert.deepEqual(fitField({ type: "date", optional: true }, undefined), { value: null });
    assert.deepEqual(fitField({ type: "date" }, null), { problem: "This field needs a value. Give a day as YYYY-MM-DD, such as 2026-12-26." });
    // Empty text is text.
    assert.deepEqual(fitField({ type: "text" }, ""), { value: "" });
  });

  it("limited to values takes those and nothing near them", () => {
    const status = { type: "text", values: ["unpaid", "paid", "404"] } as const;
    assert.deepEqual(fitField(status, "paid"), { value: "paid" });
    assert.deepEqual(fitField(status, 404), { value: "404" });
    for (const near of ["Paid", " paid", "", "void"]) assert.equal(fitField(status, near).problem, `Give one of "unpaid", "paid", "404". This is ${JSON.stringify(near)}.`);
    assert.deepEqual(fitField({ ...status, optional: true }, null), { value: null });
  });
});

describe("converting a value that is kept", () => {
  const converts = (type: CacheFieldType, from: unknown, to: unknown) => assert.deepEqual(convertExactly(type, from), { value: to }, `${show(from)} to ${type}`);
  const stays = (type: CacheFieldType, from: unknown) => assert.ok(convertExactly(type, from).problem, `${show(from)} became ${show(convertExactly(type, from).value)}`);

  it("has to mean exactly the same", () => {
    converts("integer", "12", 12);
    converts("integer", 12, 12);
    converts("integer", "12.0", 12);
    stays("integer", 12.5);
    stays("integer", "12.5");
    stays("integer", "a dozen");
    converts("number", "12.50", 12.5);
    stays("number", "0.1234567890123456789");
    stays("number", "9007199254740993");
    converts("text", 12.5, "12.5");
    converts("text", true, "true");
    converts("boolean", "false", false);
    stays("boolean", 0);
    converts("date", "2026-12-26", "2026-12-26");
    stays("date", "2026-12-26T09:12:00Z");
    stays("date", "26 December");
    converts("timestamp", "2026-12-26T12:12:00.120000+03:00", "2026-12-26T09:12:00.120Z");
    stays("timestamp", "2026-12-26T09:12:00.1234Z");
    stays("timestamp", "2026-12-26");
    converts("json", "12", "12");
    converts("json", 12, 12);
    stays("text", { a: 1 });
    stays("text", ["a"]);
  });
});

describe("comparing and showing values", () => {
  it("two values are the same when they say the same", () => {
    for (const [a, b] of [[1, 1], [null, null], ["a", "a"], [{ a: 1, b: [2] }, { b: [2], a: 1 }], [[], []]]) assert.equal(sameValue(a, b), true, JSON.stringify([a, b]));
    for (const [a, b] of [[1, "1"], [null, 0], [null, undefined], [{}, []], [{ a: 1 }, { a: 1, b: null }], [{ a: null }, { b: null }], [[1, 2], [2, 1]], [{ toString: null }, { valueOf: null }], [{}, null]]) {
      assert.equal(sameValue(a, b), false, JSON.stringify([a, b]));
      assert.equal(sameValue(b, a), false, JSON.stringify([b, a]));
    }
  });

  it("a sentence says a value in a few words", () => {
    assert.deepEqual([null, undefined, "a \"b\"\n", 5, true, [1], { a: 1 }, new Date(), () => 1].map(show), ["empty", "empty", '"a \\"b\\"\\n"', "5", "true", "a list", "an object", "a Date", "a function"]);
    assert.equal(show("x".repeat(60)), `"${"x".repeat(60)}"`);
    assert.equal(show("🧾".repeat(100)), `"${"🧾".repeat(40)}…"`);
  });
});
