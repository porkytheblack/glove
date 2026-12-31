import { test } from "node:test";
import assert from "node:assert/strict";
import { SentenceBuffer, splitSentences } from "../src/sentence-chunker";

/** Every way the text can arrive: a character at a time, in words, whole. */
function spoken(text: string): string[] {
  const inPieces = (pieces: string[]) => {
    const buffer = new SentenceBuffer();
    const said = pieces.flatMap((piece) => buffer.push(piece));
    const rest = buffer.flush();
    assert.equal([...said, rest].join("").trimEnd(), text.trimEnd(), "text was lost or changed");
    return [...said, rest].map((sentence) => sentence.trim()).filter(Boolean);
  };
  const whole = inPieces([text]);
  assert.deepEqual(inPieces([...text]), whole, "a token boundary changed where a sentence ends");
  assert.deepEqual(inPieces(text.split(/(?<=\s)|(?=[.?!])/)), whole, "a token boundary changed where a sentence ends");
  assert.deepEqual([...splitSentences(text)].map((sentence) => sentence.trim()), whole);
  return whole;
}

test("a stop ends a sentence only with a space after it", () => {
  assert.deepEqual(spoken("It costs 3.50. Do you want it?"), ["It costs 3.50.", "Do you want it?"]);
  assert.deepEqual(spoken("See glove.dev for v1.2.3 now! Really?! Yes."), ["See glove.dev for v1.2.3 now!", "Really?!", "Yes."]);
});

test("an abbreviation, an initial or a list number does not end one", () => {
  assert.deepEqual(spoken("Take a snack, e.g. an apple. Then rest."), ["Take a snack, e.g. an apple.", "Then rest."]);
  assert.deepEqual(spoken("Dr. J. Smith is in. Call at 5 p.m. today."), ["Dr. J. Smith is in.", "Call at 5 p.m. today."]);
  assert.deepEqual(spoken("1. Open the door. 2. Go in."), ["1. Open the door.", "2. Go in."]);
});

test("a paragraph ends its last sentence, whatever that ends with", () => {
  assert.deepEqual(spoken("Bring fruit, etc.\n\nThen come back."), ["Bring fruit, etc.", "Then come back."]);
  assert.deepEqual(new SentenceBuffer().push("Bring fruit, etc.\n\n"), ["Bring fruit, etc.\n\n"]);
  assert.deepEqual(spoken("Ask for Dr.\nSmith."), ["Ask for Dr.\nSmith."]);
});

test("a short word is not taken for an abbreviation", () => {
  assert.deepEqual(spoken("No. I said so. Go."), ["No.", "I said so.", "Go."]);
});

test("a closing quote or bracket stays with its sentence", () => {
  assert.deepEqual(spoken('She said "stop." Then she left (quickly.) Fine.'), ['She said "stop."', "Then she left (quickly.)", "Fine."]);
});

test("a sentence is told as soon as the space after it arrives, the last one on flush", () => {
  const buffer = new SentenceBuffer();
  assert.deepEqual(buffer.push("Hello there."), []);
  assert.deepEqual(buffer.push(" How"), ["Hello there. "]);
  assert.deepEqual(buffer.push(" are you?"), []);
  assert.equal(buffer.flush(), "How are you?");
  assert.equal(buffer.flush(), "");
});
