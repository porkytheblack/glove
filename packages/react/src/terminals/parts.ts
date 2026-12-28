import type { ComponentType, ReactNode } from "react";
import type {
  AnswerView, ButtonView, ChoiceInputView, FactView, FileInputView, InputView, ItemView, LocationInputView, NoticeView, TabView, TerminalView,
  TextInputView,
} from "glove-terminals/client";

interface InTerminal {
  terminal: TerminalView;
}

interface InTab extends InTerminal {
  tab: TabView;
}

/** What each part of a terminal is given: the thing it draws under its own name, and where that stands. */
export interface TerminalPartProps {
  /** Around the whole terminal. `children` are its tabs. */
  Card: InTerminal & { children: ReactNode };
  /** While there is nothing to see yet. */
  Loading: InTerminal;
  /** Something the person should know, of the terminal or of one tab. */
  Notice: InTerminal & { notice: NoticeView; tab?: TabView };
  /** Around the row of tabs, when one of several is open at a time. */
  Tabs: InTerminal & { children: ReactNode };
  Tab: InTab;
  /** Around what belongs to one tab. */
  Panel: InTab & { children: ReactNode };
  Heading: InTab & { heading: string };
  Headline: InTab & { headline: NonNullable<TabView["headline"]> };
  Summary: InTab & { summary: string };
  Facts: InTab & { facts: ReadonlyArray<FactView> };
  /** Markdown. */
  Content: InTab & { content: string };
  Images: InTab & { images: TabView["images"] };
  Files: InTab & { files: TabView["files"] };
  /** Around the items of one section. */
  List: InTab & { section?: string; children: ReactNode };
  /** `children` are the item's facts and buttons. */
  Item: InTab & { item: ItemView; children?: ReactNode };
  Source: InTab & { source: NonNullable<TabView["source"]> };
  /** Around an input. `children` are the input, its hint and what is wrong with it. */
  Field: InTab & { input: InputView; children: ReactNode };
  /** Text, a number, an email address, a phone number, a day or a secret. */
  Input: InTab & { input: TextInputView };
  Choice: InTab & { input: ChoiceInputView };
  Upload: InTab & { input: FileInputView };
  Location: InTab & { input: LocationInputView };
  /** What goes with an input, or what a button will do. */
  Hint: InTab & { hint: string };
  Problem: InTab & { problem: string; input: InputView };
  /** Around the buttons of a tab or an item. */
  Buttons: InTab & { item?: ItemView; children: ReactNode };
  Button: InTab & { button: ButtonView; item?: ItemView };
  /** In place of a button that takes two taps, after the first. */
  Confirm: InTab & { button: ButtonView; asking: NonNullable<ButtonView["asking"]> };
  Answer: InTab & { answer: AnswerView };
  /** An icon by its name, or one emoji. The parts that come with this use it. */
  Icon: { name: string };
}

export type TerminalPartName = keyof TerminalPartProps;
export type TerminalParts = { [Name in TerminalPartName]: ComponentType<TerminalPartProps[Name]> };
