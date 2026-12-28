"use client";

// Plain elements for every part an app doesn't define itself. They have no
// styles, and `data-terminal` on each says which part it is.

import { createContext, useContext, useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { contentHtml, isEmoji, type ChoiceInputView, type FactView, type OptionView } from "glove-terminals/client";
import type { TerminalPartProps, TerminalParts } from "./parts";

export const PlainIcon: TerminalParts["Icon"] = ({ name }) => isEmoji(name) ? <span aria-hidden="true">{name}</span> : null;

/** The parts that others are made of, so that an app has to define them only once. */
export const SharedParts = createContext<Partial<Pick<TerminalParts, "Icon" | "Button">>>({});

function Icon({ name }: { name?: string }): ReactNode {
  const Part = useContext(SharedParts).Icon ?? PlainIcon;
  return name ? <Part name={name} /> : null;
}

/** A link to somewhere else. It says where it goes when its words don't. */
function Elsewhere({ href, children, host }: { href: string; children: string; host?: string }): ReactNode {
  const says = !host || children.toLowerCase().includes(host.toLowerCase());
  return <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}{!says && ` (${host})`}</a>;
}

/** The arrow keys go from tab to tab, as people who use a keyboard expect. */
function moveBetweenTabs(event: KeyboardEvent<HTMLElement>): void {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
  const at = tabs.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
  const step = { ArrowRight: forward, ArrowLeft: -forward }[event.key];
  const next = step ? tabs.at((at + step) % tabs.length) : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}

function Options({ options, type, disabled }: { options: ReadonlyArray<OptionView>; type: "radio" | "checkbox"; disabled: boolean }): ReactNode {
  const name = useId();
  return options.map((option) => (
    <label key={option.id} data-terminal="option">
      <input type={type} name={name} checked={option.chosen} disabled={disabled} onChange={option.choose} />
      <Icon name={option.icon} /><span>{option.label}</span>{option.detail && <small>{option.detail}</small>}
    </label>
  ));
}

function Menu({ input, choose }: { input: ChoiceInputView; choose: string }): ReactNode {
  return (
    <select
      multiple={input.multiple} disabled={input.disabled} aria-invalid={input.problem !== undefined} data-terminal="menu"
      value={input.multiple ? [...input.value] : input.value[0] ?? ""}
      onChange={(event) => { input.set([...event.target.selectedOptions].map((option) => option.value).filter(Boolean)); }}
    >
      {!input.multiple && <option value="">{choose}</option>}
      {input.options.map(({ id, label, detail }) => <option key={id} value={id}>{detail ? `${label}, ${detail}` : label}</option>)}
    </select>
  );
}

/** The question of a button that takes two taps, with the app's own buttons under it. */
function Confirm({ button, asking, tab, terminal }: TerminalPartProps["Confirm"]): ReactNode {
  const Button = useContext(SharedParts).Button ?? PlainButton;
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => { place.current?.querySelector("button")?.focus(); }, []);
  const { does, note, asking: _, ...sure } = button;
  return (
    <div ref={place} role="group" aria-label={asking.question} data-terminal="confirm" onKeyDown={(event) => { if (event.key === "Escape") asking.no(); }}>
      <p dir="auto">{asking.question}</p>
      <Button button={{ ...sure, press: asking.yes }} tab={tab} terminal={terminal} />
      <Button button={{ id: "back", label: asking.back, quiet: true, disabled: false, busy: false, press: asking.no }} tab={tab} terminal={terminal} />
    </div>
  );
}

const PlainButton: TerminalParts["Button"] = ({ button }) => (
  <button type="button" data-style={button.style} data-quiet={button.quiet} data-tone={button.tone} disabled={button.disabled} aria-busy={button.busy} data-terminal="button" onClick={button.press}>
    <Icon name={button.icon} />{button.label}
  </button>
);

const Facts = ({ facts }: { facts: ReadonlyArray<Omit<FactView, "value"> & { value: string }> }): ReactNode => (
  <dl data-terminal="facts">
    {facts.map((fact, index) => (
      <div key={index} data-kind={fact.kind} data-tone={fact.tone}>
        <dt><Icon name={fact.icon} />{fact.name}</dt>
        <dd>{fact.href ? <Elsewhere href={fact.href}>{fact.value}</Elsewhere> : fact.value}</dd>
      </div>
    ))}
  </dl>
);

export const DEFAULT_PARTS: Omit<TerminalParts, "Icon"> = {
  Card: ({ terminal, children }) => (
    <section data-terminal="card" data-state={terminal.state} data-layout={terminal.layout} lang={terminal.lang} aria-busy={terminal.busy}>
      {terminal.asks && <p data-terminal="asks">{terminal.asks}</p>}
      {terminal.title && <h3 dir="auto">{terminal.title}</h3>}
      {terminal.prompt && <p data-terminal="prompt" dir="auto">{terminal.prompt}</p>}
      {children}
      {terminal.until && <p data-terminal="until" suppressHydrationWarning>{terminal.until}</p>}
    </section>
  ),
  Loading: ({ terminal }) => <p data-terminal="loading" role="status">{terminal.words.loading}</p>,
  Notice: ({ notice: { text, wrong, link, retry } }) => (
    <p data-terminal="notice" data-wrong={wrong} role="status">
      {text}
      {link && <>{" "}<a href={link.href}>{link.label}</a></>}
      {retry && <>{" "}<button type="button" onClick={retry.press}>{retry.label}</button></>}
    </p>
  ),
  Tabs: ({ children }) => <div role="tablist" data-terminal="tabs" onKeyDown={moveBetweenTabs}>{children}</div>,
  Tab: ({ tab }) => (
    <button type="button" role="tab" aria-selected={tab.chosen} tabIndex={tab.chosen ? 0 : -1} data-tone={tab.tone} data-terminal="tab" onClick={tab.choose}>
      <Icon name={tab.icon} /><span dir="auto">{tab.label}</span>{tab.headline?.value && <strong dir="auto">{tab.headline.value}</strong>}
    </button>
  ),
  Panel: ({ tab, terminal, children }) => (
    <div role={terminal.layout === "tabs" ? "tabpanel" : "group"} aria-label={tab.label} data-terminal="panel" data-tone={tab.tone} data-answered={tab.answer !== undefined}>{children}</div>
  ),
  Heading: ({ heading, tab }) => <h4 dir="auto" data-terminal="heading"><Icon name={tab.icon} />{heading}</h4>,
  Headline: ({ headline }) => (
    <p data-terminal="headline" data-kind={headline.kind} data-tone={headline.tone} dir="auto">
      {headline.value && <strong>{headline.value}</strong>} {headline.caption && <span>{headline.caption}</span>}
    </p>
  ),
  Summary: ({ summary }) => <p data-terminal="summary" dir="auto">{summary}</p>,
  Facts,
  // Everything in it is escaped except the Markdown it knows.
  Content: ({ content }) => <div data-terminal="content" dir="auto" dangerouslySetInnerHTML={{ __html: contentHtml(content) }} />,
  Images: ({ images }) => (
    <div data-terminal="images">{images.map(({ url, alt }) => <img key={url} src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" />)}</div>
  ),
  Files: ({ files }) => (
    <ul data-terminal="files">{files.map(({ url, name }) => <li key={url}><a href={url} target="_blank" rel="noopener">{name}</a></li>)}</ul>
  ),
  List: ({ section, children }) => <>{section && <h5 dir="auto" data-terminal="section">{section}</h5>}<ul data-terminal="list">{children}</ul></>,
  Item: ({ item, children }) => {
    const row = (
      <>
        {item.image ? <img src={item.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Icon name={item.icon} />}
        <span dir="auto">{item.title}</span>{item.detail && <small dir="auto">{item.detail}</small>}
        {item.value && <strong dir="auto">{item.value}</strong>}{item.badge && <em dir="auto">{item.badge}</em>}
      </>
    );
    return (
      <li data-terminal="item" data-selected={item.selected}>
        {item.press ? <button type="button" aria-pressed={item.selected} onClick={item.press}>{row}</button> : row}
        {children}
      </li>
    );
  },
  Source: ({ source }) => (
    <p data-terminal="source" suppressHydrationWarning>{source.href ? <Elsewhere href={source.href} host={source.host}>{source.text}</Elsewhere> : source.text}</p>
  ),
  Field: ({ input, terminal, children }) => {
    const label = <><Icon name={input.icon} />{input.label}{!input.required && <small> {terminal.words.optional}</small>}</>;
    // One label can only belong to one control.
    const several = input.kind === "file" || input.kind === "location" || (input.kind === "choice" && input.display === "list");
    return several
      ? <fieldset data-terminal="field" data-kind={input.kind}><legend>{label}</legend>{children}</fieldset>
      : <label data-terminal="field" data-kind={input.kind}><span>{label}</span>{children}</label>;
  },
  Input: ({ input }) => {
    const common = {
      value: input.value, placeholder: input.placeholder, disabled: input.disabled, "aria-invalid": input.problem !== undefined, "aria-required": input.required, "data-terminal": "input",
    };
    return input.multiline
      ? <textarea rows={3} {...common} onChange={(event) => { input.set(event.target.value); }} />
      : <input {...common} type={input.type} step={input.type === "number" ? "any" : undefined} autoComplete={input.kind === "secret" ? "off" : undefined} onChange={(event) => { input.set(event.target.value); }} />;
  },
  Choice: ({ input, terminal }) => input.display === "menu"
    ? <Menu input={input} choose={terminal.words.choose} />
    : <Options options={input.options} type={input.multiple ? "checkbox" : "radio"} disabled={input.disabled} />,
  Upload: ({ input, terminal: { words } }) => (
    <>
      <Options options={input.options} type="checkbox" disabled={input.disabled} />
      {input.files.map(({ id, name, remove }) => (
        <span key={id} data-terminal="file">{name} <button type="button" aria-label={words.remove.replace("{name}", name)} onClick={remove}>✕</button></span>
      ))}
      <input
        type="file" multiple={input.multiple} accept={input.accept?.join(",")} disabled={!input.add} aria-label={input.multiple ? words.add_files : words.add_file}
        onChange={(event) => { input.add?.([...event.target.files ?? []]); event.target.value = ""; }}
      />
    </>
  ),
  Location: ({ input, terminal }) => <button type="button" disabled={input.disabled} onClick={input.share}>{terminal.words.share_location}</button>,
  Hint: ({ hint }) => <small data-terminal="hint" dir="auto">{hint}</small>,
  Problem: ({ problem }) => <small data-terminal="problem" role="alert">{problem}</small>,
  Buttons: ({ children }) => <div data-terminal="buttons">{children}</div>,
  Button: PlainButton,
  Confirm,
  Answer: ({ answer }) => (
    <div data-terminal="answer" role="status">
      <strong dir="auto">{answer.label}</strong>
      <p suppressHydrationWarning>{answer.by}</p>
      {answer.given.length > 0 && <Facts facts={answer.given} />}
      {answer.action && <p data-state={answer.action.state}>{answer.action.text}</p>}
    </div>
  ),
};
