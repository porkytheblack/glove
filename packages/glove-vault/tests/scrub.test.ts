import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { utf8 } from "../src/bytes.js";
import { isShort, Scrubber } from "../src/scrub.js";

const LABEL = "‹Airline password›";
const scrubber = (value: string, username?: string) =>
  new Scrubber([{ value: utf8(value), placeholder: LABEL, ...(username === undefined ? {} : { username }) }]);

/** A made-up password with the characters that encoders rewrite. */
const VALUE = `Qu/te+ b@r&<"o'k>\\%é😀 7`;

describe("taking a value out of a text", () => {
  const encodings: Record<string, (value: string) => string> = {
    "as it is": (value) => value,
    "in an address": (value) => encodeURIComponent(value),
    "in an address, with small letters": (value) => encodeURIComponent(value).replace(/%../g, (code) => code.toLowerCase()),
    "in an address, with every character written as a code": (value) => [...Buffer.from(value)].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""),
    "in an address inside an address": (value) => encodeURIComponent(encodeURIComponent(value)),
    "in a form": (value) => new URLSearchParams({ v: value }).toString().slice(2),
    "in JSON": (value) => JSON.stringify(value).slice(1, -1),
    "in JSON inside JSON": (value) => JSON.stringify(JSON.stringify(value)).slice(3, -3),
    "in JSON with every character outside ASCII escaped, and slashes too": (value) =>
      JSON.stringify(value).slice(1, -1).replace(/\//g, "\\/").replace(/[^\x20-\x7e]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`),
    "in a script": (value) => [...value].map((letter) => `\\u{${letter.codePointAt(0)!.toString(16)}}`).join(""),
    "in HTML": (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    "in HTML, in other spellings": (value) => value.replace(/&/g, "&#x26;").replace(/</g, "&#60;").replace(/>/g, "&#X3E;").replace(/"/g, "&#x22;").replace(/'/g, "&apos;").replace(/\//g, "&#x2F;"),
    "in HTML inside HTML": (value) => value.replace(/&/g, "&amp;amp;").replace(/</g, "&amp;lt;").replace(/>/g, "&amp;gt;").replace(/"/g, "&amp;quot;").replace(/'/g, "&amp;#39;"),
    "in base64": (value) => Buffer.from(value).toString("base64"),
    "in base64url": (value) => Buffer.from(value).toString("base64url"),
    "in base64 of one byte for each letter, as btoa makes it": (value) => btoa(value.replace("😀", "ÿ")),
    "in hex": (value) => Buffer.from(value).toString("hex"),
    "in hex, in capitals with colons": (value) => Buffer.from(value).toString("hex").toUpperCase().match(/../g)!.join(":"),
  };

  for (const [name, encode] of Object.entries(encodings)) {
    it(`finds it ${name}`, () => {
      const value = name.includes("btoa") ? VALUE.replace("😀", "ÿ") : VALUE;
      const text = `<p>before ${encode(VALUE)} after</p>`;
      assert.equal(scrubber(value).text(text), `<p>before ${LABEL} after</p>`);
      assert.equal(scrubber(value).has(text), true);
    });
  }

  it("finds it where its bytes were read with the wrong character set, and in every encoding of that", () => {
    const misread = Buffer.from(VALUE).toString("latin1");
    assert.ok(misread.includes("Ã©"), "é has become two letters");
    for (const [name, encode] of Object.entries(encodings)) {
      if (name.includes("btoa")) continue;
      assert.equal(scrubber(VALUE).text(`before ${encode(misread)} after`), `before ${LABEL} after`, name);
    }
    // Windows-1252 has letters of its own where Latin-1 has none.
    assert.equal(scrubber("made-up-€-“secret”").text("got made-up-â‚¬-â€œsecretâ€\u009d."), `got ${LABEL}.`);
    // A page in another character set says so, and is searched for what the bytes look like there.
    const cyrillic = "пароль-made-up-1";
    const shown = new TextDecoder("windows-1251").decode(Buffer.from(cyrillic));
    assert.equal(shown, "РїР°СЂРѕР»СЊ-made-up-1");
    assert.equal(scrubber(cyrillic).readAs("windows-1251").text(`got ${shown}.`), `got ${LABEL}.`);
    assert.equal(scrubber(cyrillic).readAs("windows-1251").text(`got ${cyrillic}.`), `got ${LABEL}.`);
  });

  it("finds it where some of its letters could not be written", () => {
    const value = "Zürich-Überweg-😀-7";
    for (const shown of ["Z?rich-?berweg-?-7", "Z??rich-??berweg-????-7", "Z?rich-?berweg-??-7", "Z\ufffdrich-\ufffdberweg-\ufffd-7", "Zrich-berweg--7"]) {
      assert.equal(scrubber(value).text(`got ${shown}!`), `got ${LABEL}!`, shown);
    }
    // Next to nothing of this one is left, and a row of question marks is not a secret.
    assert.equal(scrubber("密码密码密码-1").text("What??????-1 now"), "What??????-1 now");
  });

  it("finds letters written by name or as single bytes in an address", () => {
    assert.equal(scrubber("Zürich-é-secret").text("got Z&uuml;rich-&eacute;-secret, Z%FCrich-%e9-secret"), `got ${LABEL}, ${LABEL}`);
    assert.equal(scrubber("made-up½ÿ×secret\u00a0x").text("got made-up&frac12;&yuml;&times;secret&nbsp;x"), `got ${LABEL}`);
  });

  it("cuts a text after so many letters, and leaves no letter that holds bits of a value beyond the cut", () => {
    const value = "ÿÿÿ???>>>~~~";
    const encoded = Buffer.concat([Buffer.alloc(31, "x"), Buffer.from(value), Buffer.alloc(9, "y")]).toString("base64").replace(/\+/g, "%2B").replace(/\//g, "%2F");
    const whole = scrubber(value).text(encoded);
    const start = whole.indexOf(LABEL);
    assert.ok(start > 30, whole);
    for (let most = start - 6; most < start + LABEL.length + 6; most++) {
      assert.equal(scrubber(value).text(encoded, encoded.length, most), whole.slice(0, most), `after ${most}`);
      assert.ok(whole.startsWith(scrubber(value).text(encoded, most).slice(0, start)), `before ${most}`);
    }
  });

  it("finds it in base64 whatever stands before and after it, in both alphabets, and leaves no letter that holds its bits", () => {
    for (const value of ["made-up-secret", "made-up-secret-1", "made-up-secret-12", "ÿÿÿ???>>>~~~"]) {
      for (let before = 0; before < 6; before++) {
        for (let after = 0; after < 4; after++) {
          const plain = Buffer.concat([Buffer.alloc(before, "x"), Buffer.from(value), Buffer.alloc(after, "y")]);
          for (const form of ["base64", "base64url"] as const) {
            const encoded = plain.toString(form);
            const clean = scrubber(value).text(`"${encoded}"`);
            assert.ok(clean.includes(LABEL), `${value} after ${before} and before ${after} bytes in ${form}`);
            const [head, tail] = clean.slice(1, -1).split(LABEL) as [string, string];
            // No letter that is left may cover any of the value's bits: the head ends before its first one, and the tail starts after its last.
            assert.ok(encoded.startsWith(head) && head.length * 6 <= before * 8, `head ${head}`);
            assert.ok(encoded.endsWith(tail) && (tail === "" || (encoded.length - tail.length) * 6 >= (before + Buffer.from(value).length) * 8), `tail ${tail}`);
          }
        }
      }
    }
  });

  it("finds base64 in an address, and base64 broken into lines", () => {
    const value = "ÿÿÿ???>>>~~~made-up-made-up-made-up-made-up-made-up-made-up";
    const encoded = Buffer.from(`user:${value}`).toString("base64");
    assert.ok(encoded.includes("/") || encoded.includes("+"));
    assert.equal(scrubber(value).text(encodeURIComponent(encoded)).includes("%"), false);
    const lines = encoded.replace(/.{64}/g, "$&\r\n");
    const clean = scrubber(value).text(lines);
    assert.ok(clean.endsWith(LABEL), clean);
    assert.equal(scrubber(value).has(clean), false);
  });

  it("swaps a whole Basic pair when the username is known", () => {
    const pair = Buffer.from("jo@example.com:made-up-secret").toString("base64");
    assert.equal(scrubber("made-up-secret", "jo@example.com").text(`authorization: Basic ${pair}`), `authorization: Basic ${LABEL}`);
  });

  it("finds digits with spaces and dashes, whichever way they were saved", () => {
    for (const saved of ["4111111111111111", "4111 1111 1111 1111", "4111-1111-1111-1111"]) {
      for (const shown of ["4111111111111111", "4111 1111 1111 1111", "4111-1111-1111-1111", "4111\u00a01111\u00a01111\u00a01111", "4111%201111%201111%201111"]) {
        assert.equal(scrubber(saved).text(`card ${shown}.`), `card ${LABEL}.`, `${saved} shown as ${shown}`);
      }
    }
  });

  it("finds a value that was trimmed, or whose accents or line ends were rewritten", () => {
    assert.equal(scrubber("  made-up-secret \n").text("got made-up-secret!"), `got ${LABEL}!`);
    assert.equal(scrubber("cafe\u0301-secret").text("got café-secret"), `got ${LABEL}`);
    assert.equal(scrubber("café-secret").text("got cafe\u0301-secret"), `got ${LABEL}`);
    assert.equal(scrubber("line one\nline two").text("got line one\r\nline two."), `got ${LABEL}.`);
    assert.equal(scrubber("line one\nline two").text("got line+one%0D%0Aline+two."), `got ${LABEL}.`);
  });

  it("finds a hex key in the other case, and leaves the case of a password alone", () => {
    const hex = "00ff11ee22dd33cc44bb55aa";
    assert.equal(scrubber(hex).text(hex.toUpperCase()), LABEL);
    assert.equal(scrubber("Made-Up-Secret").text("made-up-secret"), "made-up-secret");
  });

  it("finds every copy, next to each other too, and the longer of two values that overlap", () => {
    const both = new Scrubber([
      { value: utf8("secret-one"), placeholder: "‹A›" },
      { value: utf8("secret-one-and-more"), placeholder: "‹B›" },
    ]);
    assert.equal(both.text("secret-onesecret-one secret-one-and-more!"), "‹A›‹A› ‹B›!");
  });

  it("cleans names, numbers and nested values of a JSON result", () => {
    const clean = scrubber("123456").json({ a: 123456, b: [1234567, "x123456", null, true, 1.5], "k-123456": { deep: "123 456" } });
    assert.deepEqual(clean, { a: LABEL, b: [`${LABEL}7`, `x${LABEL}`, null, true, 1.5], [`k-${LABEL}`]: { deep: LABEL } });
  });

  it("leaves other text exactly as it was", () => {
    const text = "100% of \\ & + %zz &nope; &#xD800; \\u12 %C3%28 \u{1F600} ordinary text";
    assert.equal(scrubber("made-up-secret").text(text), text);
    assert.equal(scrubber("made-up-secret").has(text), false);
  });

  it("stays quick on text made to slow it down", () => {
    const started = performance.now();
    const hostile = ["\\".repeat(100_000), "%25".repeat(50_000), `%${"25".repeat(50_000)}`, "&amp;".repeat(20_000), "aaaaaaaaab".repeat(10_000), "&#".repeat(40_000)];
    for (const text of hostile) assert.equal(scrubber("aaaaaaaaaaaaaaaaaaaaaaaaaaaa\\\\%%&&").text(text), text);
    assert.ok(performance.now() - started < 8_000, `${Math.round(performance.now() - started)} ms`);
  });

  it("counts characters, not bytes, for what is too short to swap, and only those that would be shown", () => {
    for (const short of ["12345", "éééé😀", "12345\n", "  1234  ", "12-34-5", "12 34 5", "e\u0301e\u0301e\u0301e\u0301"]) assert.equal(isShort(utf8(short)), true, short);
    for (const long of ["123456", "12-34-56", "abcde1", "ab-cd-", "a b c d"]) assert.equal(isShort(utf8(long)), false, long);
    // Not even a mistake in the caller makes it swap a short value.
    assert.equal(new Scrubber([{ value: utf8("123"), placeholder: LABEL }]).text("call 123"), "call 123");
  });
});
