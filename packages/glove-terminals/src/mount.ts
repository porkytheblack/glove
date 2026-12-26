// Giving a Glove agent its terminals: the tools, the ones it writes in its
// replies, and hearing of the answers.

import {
  isTurnSuspended, type IGloveRunnable, type Message, type ToolCallAuthority, type ToolCallContext, type ToolResultData,
} from "glove-core";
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
  /** Tell the agent about terminals in its system prompt. True when left out. */
  readonly describe?: boolean;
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
  const { agent = glove.store.identifier, speaker, inReplies, describe, changed, ...rest } = config;
  const { runToolCall, addToolCallGuard } = glove;
  if (!runToolCall || !addToolCallGuard) throw tooOld("addToolCallGuard and runToolCall");
  const outsiders = new Outsiders(glove);

  /** Tell the agent something that isn't its owner's word. Rejects when it couldn't be told. */
  const inform = async (id: string, outside: boolean, kind: string, content: string) => {
    await glove.emitEvent({ id: eventId(id, outside), source: "glove-terminals", kind, content, whenIdle: "wake" });
    await finished(glove.processEvents());
  };

  const terminals = createTerminals({
    ...rest,
    agent,
    actions: {
      has: (name) => glove.tools.some((tool) => tool.name.toLowerCase() === name.toLowerCase()),
      async run({ tool, input }, { terminal, answer }) {
        const { by, via, tab } = answer;
        const uid = `terminal:${terminal.id}:${tab}`;
        const result = await outsiders.pressing(uid, by.outside, () => runToolCall.call(glove, { name: tool, input: input ?? {}, uid }, {
          // The person read what it does and pressed it. An answer in words is what the agent made of it, so there they are asked.
          approved: via === "tap" && !by.outside,
          retries: 0,
          authority: { kind: "person", ...(by.id ? { id: by.id } : {}), ...(by.outside ? { outside: true } : {}) },
        }));
        return { ok: result.status === "success", ...noteOf(result) };
      },
    },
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

  const removeGuard = addToolCallGuard.call(glove, outsiders.guard);
  glove.addSubscriber(outsiders.subscriber);
  const takeBack = await equipAgent(glove, {
    ...rest, terminals,
    ...(inReplies === undefined ? {} : { inReplies }), ...(describe === undefined ? {} : { describe }),
    async speaker(call) {
      const { outside, ...speaking } = await speaker?.(call) ?? speakerOf(call?.actor?.authority);
      return { ...speaking, outside: outside || outsiders.inThisTurn };
    },
  });
  await terminals.resume();

  return Object.assign(terminals, {
    unmount() {
      takeBack();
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
  const { terminals, link, speaker, savedTemplates, caches, icons, pictures, failed, inReplies = true, describe = true } = options;
  if (inReplies && !glove.addReplyReader) throw tooOld("addReplyReader");
  let templates = await terminals.templates();
  let names: string[] = [];

  const giveTools = () => {
    const tools = terminalTools({
      terminals, link, inReplies, templates,
      speaker: async (call) => await speaker?.(call) ?? speakerOf(call?.actor?.authority),
      opened: async ({ id }, url) => { await glove.notifySubscribers("terminal_opened", { id, url }); },
      ...(savedTemplates ? { saved: async () => { templates = await terminals.templates(); giveTools(); } } : {}),
      ...(icons ? { icons } : {}),
    });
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

  const guide = describe ? terminalGuide({ inReplies, caches: caches !== undefined, templates: templates.length > 0 || savedTemplates !== undefined }) : "";
  if (guide) glove.setSystemPrompt([guide, glove.getSystemPrompt()].filter(Boolean).join("\n\n"));

  return () => {
    stopReading?.();
    glove.replaceTools(names, []);
    if (guide) glove.setSystemPrompt(glove.getSystemPrompt().replace(guide, () => "").trimStart());
  };
}

const tooOld = (missing: string) => new Error(`Terminals need a newer glove-core: this agent has no ${missing}.`);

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

function noteOf({ status, data, message }: ToolResultData): { note?: string } {
  const note = status === "success" ? data ?? message : message ?? data;
  return note === undefined || note === null || note === "" ? {} : { note: typeof note === "string" ? note : JSON.stringify(note) };
}

/** Whether the agent was told of this answer and said something after it. */
function heardOf({ id }: StoredTerminal, messages: ReadonlyArray<Message>): boolean {
  const told = messages.findIndex((message) => message.sender === "user" && message.text.includes(`(${id}) was answered`));
  return told >= 0 && messages.slice(told + 1).some((message) => message.sender === "agent");
}
