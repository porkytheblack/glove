// What somebody said, as an agent reads it: in an element that says who it was.

/** Their words as they said them. They can hold code, and nothing in them can end the element they stand in. */
export const quotedIn = (tag: string, words: string): string => words.replaceAll(new RegExp(`<(?=/${tag}\\b)`, "gi"), "&lt;");

export const escapeAttribute = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("\"", "&quot;").replaceAll("<", "&lt;");
