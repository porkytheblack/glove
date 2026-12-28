// What a card shows and says, whoever draws it: the page of this package or an app with parts of its own.

import { httpsAddress } from "../address";
import type { TerminalDocument, TerminalInput, TerminalItem, TerminalOption, TerminalTab } from "../document";
import { isFields } from "../objects";
import { writeOut } from "../path";
import type { AnswerAction, TerminalAnswer, TerminalObject } from "../terminal";
import { say, type TerminalPageWords } from "./words";

/** `one` tab, a row of `tabs` of which one is open, or several beside each other. In `all`, each has its own answer. */
export type CardLayout = "one" | "tabs" | "carousel" | "compare" | "all";

export function layoutOf({ tabs = [], mode, layout }: TerminalDocument): CardLayout {
  return tabs.length < 2 ? "one" : mode === "multi" ? "all" : layout ?? "tabs";
}

/** The tab that is open at first: the one that was answered, or else the first. */
export function firstTab(tabs: ReadonlyArray<TerminalTab>, answers: ReadonlyArray<TerminalAnswer>): TerminalTab | undefined {
  return tabs.find((tab) => answers.some((answer) => answer.tab === tab.id)) ?? tabs[0];
}

export function whoAsks({ name, works_for }: TerminalObject["agent"], words: TerminalPageWords): string {
  if (name && works_for) return say(words.asks_for, { agent: name, person: works_for });
  return say(words.asks, { agent: name ?? (works_for ? say(words.somebodys_agent, { person: works_for }) : words.an_agent) });
}

export interface ItemGroup {
  readonly section?: string;
  readonly items: ReadonlyArray<TerminalItem>;
}

/** Neighbours with the same section belong together. */
export function groupsOf(items: ReadonlyArray<TerminalItem>): ItemGroup[] {
  const groups: Array<{ section?: string; items: TerminalItem[] }> = [];
  for (const item of items) {
    const section = textOf(item.section);
    if (!groups.length || groups.at(-1)!.section !== section) groups.push({ ...(section ? { section } : {}), items: [] });
    groups.at(-1)!.items.push(item);
  }
  return groups;
}

/** Where something was read, when it can be said. */
export function sourceOf({ source }: Pick<TerminalTab, "source">): { readonly site: string; readonly address?: URL; readonly at?: string } | undefined {
  const address = httpsAddress(source?.url);
  const site = source?.name ?? address?.hostname.replace(/^www\./, "");
  if (!site) return undefined;
  const at = source?.read_at && !Number.isNaN(Date.parse(source.read_at)) ? source.read_at : undefined;
  return { site, ...(address ? { address } : {}), ...(at ? { at } : {}) };
}

export function optionLabel({ label, detail }: TerminalOption): string {
  return detail ? `${label}, ${detail}` : label;
}

/** What was given with an answer, by the labels of its inputs. */
export function givenWith(answer: TerminalAnswer, inputs: ReadonlyArray<TerminalInput>, words: TerminalPageWords): Array<{ readonly name: string; readonly value: string }> {
  return inputs.flatMap((input) => {
    const value = answer.secrets?.some((secret) => secret.input === input.id) ? "••••••" : writeGiven(input, answer.inputs[input.id], words);
    return value ? [{ name: input.label, value }] : [];
  });
}

/** A value as the person knows it. */
function writeGiven(input: TerminalInput, value: unknown, { one_file, many_files }: TerminalPageWords): string {
  if (value === undefined || value === null) return "";
  if (input.kind === "location") return isFields(value) ? `${writeOut(value.lat)}, ${writeOut(value.lng)}` : "";
  const label = (one: unknown) => input.options?.find((option) => option.id === one)?.label;
  if (input.kind === "file") {
    const files = Array.isArray(value) ? value : [value];
    const named = files.map(label).filter((one) => one !== undefined);
    const others = files.length - named.length;
    return [...named, ...(others ? [others === 1 ? one_file : say(many_files, { count: String(others) })] : [])].join(", ");
  }
  return Array.isArray(value) ? value.map((one) => label(one) ?? writeOut(one)).join(", ") : label(value) ?? writeOut(value);
}

/** How the call of a button went. */
export function howItWent({ state, note }: AnswerAction, words: TerminalPageWords): string {
  const went = { pending: words.running, running: words.running, done: words.done, failed: words.failed, unknown: words.unknown }[state];
  return note ? `${went}: ${note}` : went;
}

export const textOf = (value: unknown): string | undefined => value === undefined || value === null || value === "" ? undefined : String(value);

/** The ids that a choice begins with. */
export const chosenAtFirst = (start: unknown): string[] => (Array.isArray(start) ? start : [start]).filter((one) => one !== undefined && one !== null).map(String);
