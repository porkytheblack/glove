// Words somebody wrote that a person will read on a prompt: a title, a name,
// an agent's reason, a text to sign.

/**
 * Characters nobody sees: line breaks, those that hide in a text or turn its
 * direction, and halves of a character. With them a prompt could read as
 * something else than it says.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const EACH_UNSEEN = new RegExp(UNSEEN, "gu");

export function hasUnseen(text: string): boolean {
  return UNSEEN.test(text);
}

/** The words on one line, without what nobody sees, and cut when they are longer than `longest`. */
export function oneLine(words: string, longest: number): string {
  const clean = words.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\p{Cs}]/gu, "").trim();
  // The cut may fall in the middle of a character, and half of one is no text.
  return clean.length > longest ? `${clean.slice(0, longest).replace(/\p{Cs}$/u, "")}…` : clean;
}

/** A text as it is, with everything nobody sees but line breaks and tabs written out, such as `⟨U+202E⟩`. */
export function withUnseenShown(text: string): string {
  return text.replace(EACH_UNSEEN, (letter) =>
    letter === "\n" || letter === "\t" ? letter : `⟨U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
}
