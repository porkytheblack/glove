// Giving a Glove agent its terminals: the tools, the ones it writes in its
// replies, and hearing of the answers.

import { isTurnSuspended, type IGloveRunnable, type Message, type ToolCallAuthority, type ToolCallContext } from "glove-core";
import { buttonCalls, tooOld } from "./buttons";
import { pictureRule } from "./design";
import { terminalGuide } from "./guide";
import type { TerminalsConfig } from "./host";
import { Outsiders, eventId } from "./outsiders";
import { terminalReplyReader } from "./reply";
import { createTerminals, type AgentTerminals } from "./terminals";
import type { StoredTerminal } from "./terminal";
import { terminalTools, type TerminalSpeaker } from "./tools";

export interface TerminalToolOptions {
  /**
   * Who the agent is talking with, for answers they give in words. Left out,
   * it is whoever the call says it runs for, or else the person the agent
   * works for.
   */
  readonly speaker?: (call: ToolCallContext | undefined) => TerminalSpeaker | undefined | Promise<TerminalSpeaker | undefined>;
  /** Read the terminals an agent writes in its replies. True when left out. Turn it off when nobody sees its replies as text. */
  readonly inReplies?: boolean;
  /**
   * Put a guide to terminals in front of the agent's system prompt. True when
   * left out. When the prompt is yours to write, turn this off and put
   * `terminalGuide()` where you want it.
   */
  readonly prime?: boolean;
  /** Which of the tools the agent isn't given, by name. It gets them all when left out. */
  readonly withhold?: (tool: string) => boolean;
  /**
   * Which of its terminals the agent reaches with its tools. All of them when
   * left out. An agent that talks with several people should reach only those
   * of the conversation it is in.
   */
  readonly reaches?: (terminal: StoredTerminal) => boolean;
}

/** What the mount does itself, with the agent it is mounted on. */
type GloveSide = "agent" | "actions" | "wake" | "wasWoken" | "tell";

export interface MountTerminalsConfig extends Omit<TerminalsConfig, GloveSide>, TerminalToolOptions {
  /** The name the terminals are stored under. The identifier of the agent's store when left out. */
  readonly agent?: string;
}

export interface MountedTerminals extends AgentTerminals {
  /** Take everything back off the agent, and stop what runs in the background. Its terminals stay stored. */
  unmount(): void;
}

/**
 * Give an agent terminals. It opens them in its replies or with a tool, and
 * hears of each answer in a turn of its own.
 *
 * Call it on the built agent, and give the store something that lasts: people
 * open links long after the process that made them has stopped.
 */
export async function mountTerminals(glove: IGloveRunnable, config: MountTerminalsConfig): Promise<MountedTerminals> {
  const { agent = glove.store.identifier, speaker, inReplies, prime, withhold, reaches, changed, ...rest } = config;
  const buttons = buttonCalls(glove);
  const outsiders = new Outsiders(glove, buttons.makes);

  /** Tell the agent something that isn't its owner's word. Rejects when it couldn't be told. */
  const inform = async (id: string, outside: boolean, kind: string, content: string) => {
    await glove.emitEvent({ id: eventId(id, outside), source: "glove-terminals", kind, content, whenIdle: "wake" });
    await finished(glove.processEvents());
  };

  const terminals = createTerminals({
    ...rest,
    agent,
    actions: buttons,
    async wake(terminal, note) {
      if (terminal.answers.some((answer) => answer.by.outside)) await inform(terminal.id, true, "answered", note);
      else await finished(glove.processRequest(note, undefined, { from: "host" }));
    },
    wasWoken: async (terminal) => heardOf(terminal, await glove.store.getMessages()),
    tell: (_terminal, { id, note, raised }) => inform(id, raised.some(({ by }) => by.outside), "raised", note),
    changed(terminal) {
      const { id, revision, status } = terminal;
      void glove.notifySubscribers("terminal_changed", { id, revision, status });
      changed?.(terminal);
    },
  });

  const removeGuard = glove.addToolCallGuard!(outsiders.guard);
  glove.addSubscriber(outsiders.subscriber);
  const takeBack = await equipAgent(glove, {
    ...rest, terminals,
    ...(inReplies === undefined ? {} : { inReplies }), ...(prime === undefined ? {} : { prime }), ...(withhold ? { withhold } : {}), ...(reaches ? { reaches } : {}),
    async speaker(call) {
      const { outside, ...speaking } = await speaker?.(call) ?? speakerOf(call?.actor?.authority);
      return { ...speaking, outside: outside || outsiders.inThisTurn };
    },
  });
  await terminals.resume();

  return Object.assign(terminals, {
    unmount() {
      takeBack();
      buttons.remove();
      removeGuard();
      glove.removeSubscriber(outsiders.subscriber);
      terminals.stop();
    },
  });
}

export interface EquipOptions extends TerminalToolOptions, Pick<TerminalsConfig, "link" | "savedTemplates" | "caches" | "icons" | "pictures" | "failed"> {
  readonly terminals: AgentTerminals;
}

/**
 * Give an agent the tools for its terminals, and read the ones it writes.
 * `mountTerminals` does this and delivers the answers too. Use this alone
 * when something else tells the agent of them. Returns a function that takes
 * it all back.
 */
export async function equipAgent(glove: IGloveRunnable, options: EquipOptions): Promise<() => void> {
  const { terminals, link, speaker, savedTemplates, caches, icons, pictures, failed, withhold, reaches, inReplies = true, prime = true } = options;
  if (inReplies && !glove.addReplyReader) throw tooOld("addReplyReader");
  let templates = await terminals.templates();
  let names: string[] = [];

  const giveTools = () => {
    const tools = terminalTools({
      terminals, link, inReplies, templates, ...(reaches ? { reaches } : {}),
      speaker: async (call) => await speaker?.(call) ?? speakerOf(call?.actor?.authority),
      opened: async ({ id }, url) => { await glove.notifySubscribers("terminal_opened", { id, url }); },
      ...(savedTemplates ? { saved: async () => { templates = await terminals.templates(); giveTools(); } } : {}),
      ...(icons ? { icons } : {}),
    }).filter((tool) => !withhold?.(tool.name));
    glove.replaceTools(names, tools);
    names = tools.map((tool) => tool.name);
  };
  giveTools();

  const stopReading = inReplies ? glove.addReplyReader!(terminalReplyReader({
    open: (source) => terminals.open(source),
    notify: glove.notifySubscribers,
    get templates() { return templates; },
    allowsPicture: pictureRule(pictures),
    ...(icons ? { hasIcon: (name: string) => icons.has(name) } : {}),
    ...(failed ? { failed } : {}),
  })) : undefined;

  const guide = prime ? terminalGuide({ inReplies, caches: caches !== undefined, templates: templates.length > 0 || savedTemplates !== undefined }) : "";
  if (guide) glove.setSystemPrompt([guide, glove.getSystemPrompt()].filter(Boolean).join("\n\n"));

  return () => {
    stopReading?.();
    glove.replaceTools(names, []);
    if (guide) glove.setSystemPrompt(glove.getSystemPrompt().replace(guide, () => "").trimStart());
  };
}

/** Who the agent is talking with, when only its calls say so. */
function speakerOf(authority: ToolCallAuthority | undefined): TerminalSpeaker {
  if (!authority) return { outside: false };
  // No person started this turn, so what it says of one isn't their word.
  if (authority.kind !== "person") return { outside: true };
  return { ...(authority.id ? { id: authority.id } : {}), outside: authority.outside === true };
}

/** A turn that waits for a permission has heard what it was told. */
async function finished(turn: Promise<unknown>): Promise<void> {
  try {
    await turn;
  } catch (error) {
    if (!isTurnSuspended(error)) throw error;
  }
}

/** Whether the agent was told of this answer and said something after it. */
function heardOf({ id }: StoredTerminal, messages: ReadonlyArray<Message>): boolean {
  const told = messages.findIndex((message) => message.sender === "user" && message.text.includes(`(${id}) was answered`));
  return told >= 0 && messages.slice(told + 1).some((message) => message.sender === "agent");
}
