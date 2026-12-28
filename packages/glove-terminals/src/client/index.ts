// Drawing terminals in an app of your own, without a framework.
//
// It reads a terminal from its link, keeps it in step with its host and says
// what there is to draw. The app brings the elements. For React there is
// `glove-react/terminals`, which is made of this.

import { markdown } from "../web/markdown";

export { createTerminalClient, type TerminalClient, type TerminalClientOptions } from "./client";
export { readTerminal, type ReadTerminalOptions } from "./link";
export type {
  AnswerView, ButtonView, ChoiceInputView, FactView, FileInputView, InputView, ItemView, LocationInputView, NoticeView, OptionView, TabView,
  TerminalState, TerminalView, TextInputView,
} from "./view";
export type { GivenPlace } from "./given";
export { CLIENT_WORDS, type TerminalWords } from "./words";
export type { CardLayout } from "../web/shown";
export { isEmoji } from "../address";
export type { TerminalDocument } from "../document";
export type { TerminalObject } from "../terminal";

/** The `content` of a tab as HTML. Everything in it is escaped but the Markdown it knows, so it is safe to put in a page. */
export const contentHtml = (content: string): string => markdown(content).text;
