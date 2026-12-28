"use client";

import { Fragment, type ReactNode } from "react";
import type { ButtonView, InputView, ItemView, TabView, TerminalView } from "glove-terminals/client";
import { DEFAULT_PARTS, SharedParts } from "./defaults";
import type { TerminalParts } from "./parts";
import { useTerminal, type UseTerminalOptions } from "./use-terminal";

export type TerminalViewProps = Pick<UseTerminalOptions, "url" | "draft" | "terminal">;

/**
 * Say once what every part of a terminal looks like in your app, and get a
 * component that draws any terminal with them. A part that is left out is a
 * plain element without styles.
 */
export function createTerminalView(
  parts: Partial<TerminalParts> = {},
  options: Omit<UseTerminalOptions, keyof TerminalViewProps> = {},
): (props: TerminalViewProps) => ReactNode {
  const all = { ...DEFAULT_PARTS, ...Object.fromEntries(Object.entries(parts).filter(([, part]) => part)) };
  return function Terminal(props) {
    const terminal = useTerminal({ ...options, ...props });
    return <SharedParts.Provider value={parts}><Whole terminal={terminal} parts={all} /></SharedParts.Provider>;
  };
}

type Parts = Omit<TerminalParts, "Icon">;
interface Here { terminal: TerminalView; tab: TabView }

function Whole({ terminal, parts }: { terminal: TerminalView; parts: Parts }): ReactNode {
  const { Card, Loading, Notice, Tabs, Tab } = parts;
  if (terminal.state === "loading") return <Loading terminal={terminal} />;
  return (
    <Card terminal={terminal}>
      {terminal.notice && <Notice notice={terminal.notice} terminal={terminal} />}
      {terminal.layout === "tabs" && (
        <Tabs terminal={terminal}>{terminal.tabs.map((tab) => <Tab key={tab.id} tab={tab} terminal={terminal} />)}</Tabs>
      )}
      {terminal.shown.map((tab) => <TabContent key={tab.id} terminal={terminal} tab={tab} parts={parts} />)}
    </Card>
  );
}

/** Everything of one tab, in the order in which it is read. */
function TabContent({ parts, ...here }: Here & { parts: Parts }): ReactNode {
  const { Panel, Heading, Headline, Summary, Facts, Content, Images, Files, List, Item, Source, Notice, Answer } = parts;
  const { tab, terminal } = here;
  // A tab in a row says its value there.
  const { value, ...rest } = tab.headline ?? {};
  const headline = terminal.layout === "tabs" ? (rest.caption ? rest : undefined) : tab.headline;
  return (
    <Panel {...here}>
      {tab.images.length > 0 && <Images images={tab.images} {...here} />}
      {tab.heading && <Heading heading={tab.heading} {...here} />}
      {headline && <Headline headline={headline} {...here} />}
      {tab.summary && <Summary summary={tab.summary} {...here} />}
      {tab.facts.length > 0 && <Facts facts={tab.facts} {...here} />}
      {tab.content && <Content content={tab.content} {...here} />}
      {tab.files.length > 0 && <Files files={tab.files} {...here} />}
      {tab.groups.map(({ section, items }, index) => (
        <List key={index} section={section} {...here}>
          {items.map((item) => (
            <Item key={item.id} item={item} {...here}>
              {item.facts.length > 0 && <Facts facts={item.facts} {...here} />}
              <ButtonRow buttons={item.buttons} item={item} parts={parts} {...here} />
            </Item>
          ))}
        </List>
      ))}
      {tab.source && <Source source={tab.source} {...here} />}
      {tab.inputs.map((input) => <InputField key={input.id} input={input} parts={parts} {...here} />)}
      <ButtonRow buttons={tab.buttons} parts={parts} {...here} />
      {tab.notice && <Notice notice={tab.notice} {...here} />}
      {tab.answer && <Answer answer={tab.answer} {...here} />}
    </Panel>
  );
}

function InputField({ input, parts, ...here }: Here & { input: InputView; parts: Parts }): ReactNode {
  const { Field, Hint, Problem, Input, Choice, Upload, Location } = parts;
  return (
    <Field input={input} {...here}>
      {input.kind === "choice" ? <Choice input={input} {...here} />
        : input.kind === "file" ? <Upload input={input} {...here} />
        : input.kind === "location" ? <Location input={input} {...here} />
        : <Input input={input} {...here} />}
      {input.hint && <Hint hint={input.hint} {...here} />}
      {input.problem && <Problem problem={input.problem} input={input} {...here} />}
    </Field>
  );
}

/** The buttons, each with what it does. The question of one that takes two taps is asked here, whatever the app's button looks like. */
function ButtonRow({ buttons, item, parts, ...here }: Here & { buttons: ReadonlyArray<ButtonView>; item?: ItemView; parts: Parts }): ReactNode {
  const { Buttons, Button, Confirm, Hint } = parts;
  if (!buttons.length) return null;
  return (
    <Buttons item={item} {...here}>
      {buttons.map((button) => (
        <Fragment key={button.id}>
          {button.asking ? <Confirm button={button} asking={button.asking} {...here} /> : <Button button={button} item={item} {...here} />}
          {button.does && <Hint hint={button.does} {...here} />}
          {button.note && <Hint hint={button.note} {...here} />}
        </Fragment>
      ))}
    </Buttons>
  );
}
