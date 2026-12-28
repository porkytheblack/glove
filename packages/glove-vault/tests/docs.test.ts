// The protocol document against the code: no rule without a place, no name
// that isn't there, and examples that the code would take.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { checkSealedItem } from "../src/items.js";
import { checkKeyholder } from "../src/keyholders.js";
import { checkAnswer } from "../src/releases.js";

const PROTOCOL = "docs/vaults.md";
const at = (path: string) => new URL(`../${path}`, import.meta.url);
const read = (path: string) => readFile(at(path), "utf8");

/** The words around each MUST of the protocol, and the row of the table that says where the code does it. */
const RULES: ReadonlyArray<readonly [words: string, row: string]> = [
  ["MUST NOT be told anything shaped like the value", "Tell the agent nothing shaped like the value"],
  ["The host MUST refuse it and say why", "Refuse a reference with an unknown key, and say why"],
  ["MUST turn a URI into the object form", "Turn a URI into the object form, only where a tool takes one"],
  ["destination MUST come from what the executor observes", "Take the destination from what the executor observes"],
  ["one-time key MUST live only in the executor’s memory", "Keep the one-time key in the executor’s memory, for 3 minutes"],
  ["value MUST be sealed with HPKE", "Seal with HPKE, P-256, HKDF-SHA256 and AES-256-GCM"],
  ["seal MUST be bound to the release id", "Bind the seal to release, item, field and destination"],
  ["executor MUST scan results and errors", "Search results and errors before they are stored or returned"],
  ["prompt MUST show the agent’s name", "Show the agent’s name, the title and the destination"],
  ["grant MUST apply only to work the owner started", "Let a grant cover only work the owner started"],
  ["card payment MUST be approved each time", "Have each card payment approved"],
  ["executor MUST work in this order", "Fill in a field in the eight steps, in order"],
  ["value MUST NOT appear in a script", "Keep the value out of scripts"],
  ["`co.uk` MUST be refused", "Refuse a shared suffix when an item is saved"],
  ["for this one payment and MUST NOT be stored", "Never store a card’s security code"],
  ["host MUST NOT pay again", "Never pay again after `unknown`"],
  ["Capture MUST be confirmed stopped", "Stop capture before the first key is typed"],
  ["MUST NOT be swapped for labels", "Not swap values under six characters"],
  ["app MUST check that a PRF value came back", "Check that a PRF value came back"],
  ["PRF value MUST NOT be stored or sent", "Not store or send the PRF value"],
  ["vault MUST have two ways in", "Have two ways in before the first item"],
  ["app MUST say so before the first item is saved", "Say that losing everything is final"],
  ["MUST run as its own process", "Run the executor as its own process, with its own identity"],
  ["routes MUST NOT log request or response bodies", "Not log bodies on vault routes, and put no input into errors"],
  ["recording and logging MUST be off", "Keep the browser provider’s recording and live view in hand"],
  ["host MUST relay it through the executor", "Keep the browser provider’s recording and live view in hand"],
  ["app MUST NOT claim otherwise", "Make no false claim when the keys are on your server"],
  ["browser profile MUST be sealed in the vault", "Seal a saved browser profile, or destroy it"],
  ["owner MUST be able to read their log", "Let the owner read their log"],
];

/** The rows of the table whose first heading is this one. */
function rowsUnder(text: string, heading: string): string[][] {
  const [, body = ""] = text.split(`| ${heading} |`);
  return body.split("\n\n")[0]!.split("\n").slice(2).map((row) => row.split(" | ").map((cell) => cell.replace(/^\||\|$/g, "").trim()));
}

describe("docs/vaults.md", () => {
  it("says for every MUST where the code does it, or whose part it is", async () => {
    const [rules = "", rest = ""] = (await read(PROTOCOL)).split("## Where the code does it\n");
    // The opening says what the word means, and the notes are not the protocol's.
    const protocol = rules.slice(rules.indexOf("## How it fits together")).split("\n").filter((line) => !line.startsWith(">")).join("\n");
    assert.equal(protocol.match(/\bMUST\b/g)?.length, RULES.length);
    for (const [words] of RULES) assert.equal(protocol.split(words).length, 2, words);

    const rows = rowsUnder(rest, "What a part MUST do");
    assert.deepEqual(rows.map(([rule]) => rule), [...new Set(RULES.map(([, row]) => row))]);
    for (const [rule, state, where] of rows) {
      assert.match(state ?? "", /^(Built|Not included|Process built|In part|The application|The routes are the application’s)/, rule);
      if (/^(Process b|B)uilt/.test(state!)) assert.match(where ?? "", /\]\(\.\.\/src\//, rule);
    }
  });

  it("names only functions that are where it says", async () => {
    const text = await read(PROTOCOL);
    let checked = 0;
    for (const [, names, file] of text.matchAll(/((?:`\w+`(?:, | and )?)+) in \[`[^`]+`\]\(\.\.\/src\/([^)]+)\)/g)) {
      const code = await read(`src/${file}`);
      for (const [, name] of names!.matchAll(/`(\w+)`/g)) {
        assert.match(code, new RegExp(`(?:(?:function|class|const) |^ +(?:private |async )*)${name}\\b`, "m"), `${name} in ${file}`);
        checked++;
      }
    }
    assert.ok(checked > 20);
  });

  it("gives every name that another implementation has to know", async () => {
    const text = await read(PROTOCOL);
    const [bound, signatures, messages, protocol] = await Promise.all(["bound", "signatures", "messages", "protocol"].map((name) => read(`src/${name}.ts`)));
    const union = (code: string, name: string) => [...code.split(`export type ${name} =`)[1]!.split(";")[0]!.matchAll(/"([^"]+)"/g)].map(([, value]) => `\`${value}\``);
    const names = [
      ...[...bound!.matchAll(/bound\("([^"]+)"/g)].map(([, name]) => `\`${name}:<`),
      ...[...messages!.matchAll(/^ {2}"([a-z.]+)": \{/gm)].map(([, name]) => `| \`${name}\` |`),
      ...union(signatures!, "SignedKind").map((kind) => `| ${kind} |`),
      ...union(protocol!, "VaultErrorCode"), ...union(protocol!, "VaultLogAction"),
    ];
    assert.ok(names.length > 45);
    for (const name of names) assert.ok(text.includes(name), name);
  });

  it("shows an item, a keyholder and an answer as the code takes them", async () => {
    const examples = [...(await read(PROTOCOL)).matchAll(/```json\n([^]*?)```/g)].map(([, code]) => JSON.parse(code!) as Record<string, unknown>);
    for (const [name, check] of [["sealed_fields", checkSealedItem], ["voucher", checkKeyholder], ["decision", checkAnswer]] as const) {
      const example = examples.find((entry) => name in entry);
      assert.deepEqual(check(example), example);
    }
  });
});

describe("the links", () => {
  for (const file of ["README.md", PROTOCOL]) {
    it(`of ${file} lead somewhere`, async () => {
      const text = (await read(file)).replace(/^```[^]*?^```/gm, "");
      for (const [, path = "", heading] of text.matchAll(/\]\((?!https?:)([^)#]*)(?:#([^)]*))?\)/g)) {
        const target = path ? new URL(path, at(file)) : at(file);
        assert.ok(existsSync(target), path);
        if (!heading) continue;
        const headings = [...(await readFile(target, "utf8")).matchAll(/^#+ (.*)$/gm)].map(([, title]) => title!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
        assert.ok(headings.includes(heading), `${path}#${heading}`);
      }
    });
  }
});
