import { WORDS } from "../web/words";

/** What a terminal says by itself in an app: the words of the page, and a few more. */
export const CLIENT_WORDS = {
  ...WORDS,
  loading: "Loading",
  not_loaded: "This couldn't be loaded.",
  again: "Try again",
  own_page: "This opens on a page of its own.",
  open_page: "Open it",
};

export type TerminalWords = typeof CLIENT_WORDS;
