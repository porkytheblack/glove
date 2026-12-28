// The tools an agent uses its terminals with.

import type { GloveFoldArgs, ToolCallContext, ToolResultData } from "glove-core";
import { describeProblems, type Data, type DataFields } from "./document";
import type { TerminalIcons } from "./host";
import { changedNote, openedNote, refusedNote, titleOf } from "./note";
import { isFields } from "./objects";
import { panelsOf } from "./present";
import { ANSWER_PARAMETERS, CHECK_PARAMETERS, ICONS_PARAMETERS, SAVE_PARAMETERS, UPDATE_PARAMETERS, openParameters } from "./schema";
import type { JsonSchema, TerminalTemplate } from "./template";
import type { StoredTerminal, TerminalPerson } from "./terminal";
import type { AgentTerminals, SpokenAnswerResult } from "./terminals";

/** Records of one query that the agent is given of a terminal. It can ask the cache for the others. */
const MOST_RECORDS = 50;
const MOST_LISTED = 20;
const MOST_ICONS = 50;

/** Who the agent is talking with. `outside` for anyone but the person it works for, and anyone the host can't tell. */
export interface TerminalSpeaker extends TerminalPerson {
  readonly via?: "voice" | "words";
}

export interface TerminalToolsOptions {
  readonly terminals: AgentTerminals;
  /** The address of a terminal. */
  readonly link: (terminal: StoredTerminal) => string;
  /** Who answers when the agent answers for somebody. Never taken from what the model says. */
  readonly speaker: (call: ToolCallContext | undefined) => Promise<TerminalSpeaker>;
  /** Terminals can also be written in a reply. */
  readonly inReplies: boolean;
  readonly templates: ReadonlyArray<TerminalTemplate>;
  /** Called when a template was saved. Without it the agent can't save any. */
  readonly saved?: () => Promise<void>;
  readonly icons?: TerminalIcons;
  readonly reaches?: (terminal: StoredTerminal) => boolean;
  /** A tool opened a terminal. */
  readonly opened: (terminal: StoredTerminal, url: string) => Promise<void>;
}

interface Call {
  readonly signal?: AbortSignal;
  readonly call?: ToolCallContext;
}

const tool = (name: string, description: string, jsonSchema: JsonSchema, run: (input: DataFields, call: Call) => Promise<ToolResultData>): GloveFoldArgs<unknown> => ({
  name: `glove_terminal_${name}`, description, jsonSchema,
  do: (input, _display, _glove, signal, _selection, call) => run(isFields(input as Data) ? input as DataFields : {}, { ...(signal ? { signal } : {}), ...(call ? { call } : {}) }),
});

export function terminalTools(options: TerminalToolsOptions): GloveFoldArgs<unknown>[] {
  const { terminals, link, inReplies, templates, saved, icons, reaches = () => true } = options;

  const open = async (document: DataFields): Promise<ToolResultData> => {
    const reply = await terminals.open({ document });
    if (!reply.ok) return refused(refusedNote(reply, false));
    await options.opened(reply.terminal, reply.url);
    // For whoever draws the conversation again. The model reads the note only.
    return { ...said(openedNote(reply)), renderData: { terminal: { id: reply.terminal.id, url: reply.url } } };
  };

  /** Do something with a terminal of this agent's. */
  const withTerminal = async (id: Data | undefined, run: (terminal: StoredTerminal) => Promise<ToolResultData>): Promise<ToolResultData> => {
    const terminal = typeof id === "string" ? await terminals.get(id.trim()) : undefined;
    return terminal && reaches(terminal) ? run(terminal) : refused(`You have no terminal ${JSON.stringify(id ?? "")}. glove_terminal_check without an id lists yours.`);
  };

  const tools = [
    tool("open",
      `Open a terminal: a small screen the person can look at, fill in and answer with a tap. ${inReplies ? "Usually you write it in your reply instead. Call this when nothing you write is shown as text, or when you need its link. " : ""}It takes tabs, or layers over a background to fill the screen. You get its id and link at once, and are told later when it is answered.`,
      openParameters(templates.length > 0), open),

    ...templates.map(({ template, about, data }) => tool(template,
      `${about ? `${about.trim().replace(/[.!]?$/, ".")} ` : ""}Opens the terminal "${template}" with what you give here. You get its id and link at once, and are told later when it is answered.`,
      { properties: {}, ...data, type: "object" },
      (given) => open({ template, data: given }))),

    tool("update",
      "Change a terminal that is still open. The person sees the change at once. Give only what differs. A tab that has its answer can't be changed.",
      UPDATE_PARAMETERS,
      ({ terminal: id, change }) => withTerminal(id, async (terminal) => {
        const reply = await terminals.update(terminal.id, { document: change ?? null });
        return reply.ok ? said(changedNote(reply)) : refused(`Nothing was changed. What is wrong:\n${describeProblems(reply.problems)}`);
      })),

    tool("check",
      "Read a terminal of yours as it stands: whether it is open, what people did on it, and its answers. Or close it. Without an id it lists your latest terminals.",
      CHECK_PARAMETERS,
      async ({ terminal: id, close }) => id === undefined || id === null || id === "" ? listed((await terminals.list()).filter(reaches), link) : withTerminal(id, async ({ id: of }) => {
        const closed = close === true ? await terminals.close(of) : undefined;
        const terminal = (await terminals.check(of))!;
        return told({ ...(closed === undefined ? {} : { closed }), ...seen(terminal, link(terminal)) });
      })),

    tool("answer",
      "Answer an open terminal for a person who told you their answer in words. Only when they clearly chose, and only with what they said. A button that asks twice, a file and a secret need the person's own tap.",
      ANSWER_PARAMETERS,
      ({ terminal: id, tab, button, inputs }, { signal, call }) => withTerminal(id, async (terminal) => {
        const { via, ...by } = await options.speaker(call);
        const result = await terminals.answer(terminal.id, {
          button: String(button ?? ""),
          ...(tab === undefined || tab === null ? {} : { tab: String(tab) }),
          ...(isFields(inputs ?? null) ? { inputs: inputs as DataFields } : {}),
        }, { access: "full", by }, { ...(via ? { via } : {}), ...(signal ? { signal } : {}) });
        return answered(result, link(result.terminal));
      })),
  ];

  if (saved) tools.push(tool("save",
    "Keep a terminal as a template, to open it again with other data. It then has a tool of its own, glove_terminal_ and its name. Saving under a name you used before replaces that one.",
    SAVE_PARAMETERS,
    ({ template, about, terminal: id, document, data }) => {
      const save = async (design: DataFields): Promise<ToolResultData> => {
        const problems = await terminals.saveTemplate({ template, about, ...(data ? { data } : {}), document: design } as unknown as TerminalTemplate);
        if (problems.length) return refused(`The template was not saved. What is wrong:\n${describeProblems(problems)}`);
        await saved();
        return said(`The template "${String(template)}" is saved. Open it with glove_terminal_${String(template)}.`);
      };
      if (isFields(document ?? null)) return save(document as DataFields);
      return withTerminal(id, ({ document: design, state }) => save({ ...design, ...(state ? { state } : {}) } as unknown as DataFields));
    }));

  if (icons) tools.push(tool("icons", "Find the names of icons you can use in a terminal.", ICONS_PARAMETERS, async ({ query }) => {
    const names = await icons.find(String(query ?? ""));
    return names.length ? told([...names.slice(0, MOST_ICONS)]) : said("No icon matches. Try another word, or use one emoji.");
  }));

  return tools;
}

// ─── What the agent reads ─────────────────────────────────────────────────────

const said = (text: string): ToolResultData => ({ status: "success", data: text });
const told = (data: Data): ToolResultData => ({ status: "success", data });
const refused = (message: string): ToolResultData => ({ status: "error", data: null, message });

function answered({ outcome, terminal, problems = [], note }: SpokenAnswerResult, url: string): ToolResultData {
  switch (outcome) {
    case "answered": return said(note ?? `The answer is recorded.${stillWaits(terminal)}`);
    case "done": return said("It is done. It wasn't an answer, so the terminal stays open.");
    case "unchanged": return refused(terminal.status === "open"
      ? `Nothing was recorded: that tab has its answer already, or it has no such button now.${stillWaits(terminal)}`
      : `Nothing was recorded, because the terminal is ${terminal.status}. Read it with glove_terminal_check.`);
    case "changed": return refused("Nothing was recorded: what that button shows has changed since you last looked. Read the terminal with glove_terminal_check, tell the person what is different, and ask them again.");
    case "invalid": return refused(`Nothing was recorded. What is wrong:\n${describeProblems(problems.map(({ input, problem }) => ({ at: input, problem })))}`);
    case "needs_tap": return refused(`Nothing was recorded: this one needs the person's own tap. Ask them to press it at ${url}`);
    case "sign_in": return refused("Nothing was recorded: the person has to sign in first.");
  }
}

/** The tabs a terminal still waits for, when it waits for several. */
function stillWaits(terminal: StoredTerminal): string {
  if (terminal.status !== "open" || terminal.document.mode !== "multi") return "";
  const has = new Set(terminal.answers.map((answer) => answer.tab));
  const left = panelsOf(terminal.document).filter((panel) => panel.buttons?.length && !has.has(panel.id)).map((panel) => panel.id);
  return left.length ? ` The terminal still waits for: ${left.join(", ")}.` : "";
}

function seen(terminal: StoredTerminal, url: string): DataFields {
  const { id, status, document, data, template, state, rows, answers, created_at, expires_at, ended_at, withdrawn } = terminal;
  const records = Object.entries(rows ?? {}).map(([name, all]) => [name, { count: all.length, records: all.slice(0, MOST_RECORDS) }] as const);
  return {
    id, status, ...(withdrawn ? { link: "taken away by the application" } : { url }),
    opened_at: created_at, ...(status === "open" ? { expires_at } : { ended_at: ended_at! }),
    ...(template ? { template, data: data ?? {} } : {}),
    document: document as unknown as DataFields,
    ...(state ? { state } : {}), ...(records.length ? { rows: Object.fromEntries(records) as unknown as DataFields } : {}),
    // The call a button made is the host's own business. How it ended is not.
    answers: answers.map(({ call: _call, ...answer }) => answer) as unknown as Data,
  };
}

function listed(all: StoredTerminal[], link: (terminal: StoredTerminal) => string): ToolResultData {
  const latest = all.sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || b.created_at.localeCompare(a.created_at)).slice(0, MOST_LISTED);
  return told({
    terminals: latest.map((terminal) => ({
      id: terminal.id, title: titleOf(terminal), status: terminal.status,
      ...(terminal.withdrawn ? {} : { url: link(terminal) }),
      opened_at: terminal.created_at, ...(terminal.status === "open" ? { expires_at: terminal.expires_at } : { ended_at: terminal.ended_at! }),
    })),
    ...(all.length > latest.length ? { not_listed: all.length - latest.length } : {}),
  });
}
