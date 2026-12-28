// The vault on an agent: the tools it calls, the check that no reference
// stands where none belongs, and the outcomes that come after the person took
// their time to answer.

import { getToolJsonSchema, type SubscriberAdapter, type Tool, type ToolCallContext, type ToolResultData } from "glove-core/core";
import type { GloveFoldArgs, IGloveRunnable, ToolGroup } from "glove-core/glove";
import { z } from "zod";
import { checkArguments } from "./arguments.js";
import { HTTP_MARKS, HTTP_TOOL, LIST_TOOL, SAVE_TOOL, SIGN_MARKS, SIGN_TOOL } from "./builtin.js";
import { randomBytes, toBase64url } from "./bytes.js";
import { isPlainObject } from "./canonical.js";
import { isVaultError, sentenceFor, VaultError } from "./errors.js";
import { markSchema, type Marks } from "./marks.js";
import { outcomeText } from "./outcomes.js";
import type { Untold, VaultAccess, VaultCallReply, VaultErrorCode, VaultEvent } from "./protocol.js";
import { readArguments } from "./references.js";
import type { VaultTool } from "./tools.js";

/** Which call is asked about. Undefined when something runs a tool without saying which call it is. */
type Call = ToolCallContext | undefined;

export interface MountVaultOptions {
  /** The vault, or something of yours that forwards to one. With `watch` and `outcome`, as a vault has them, the agent hears of late outcomes. Without them, pass events to `tell`. */
  readonly access: VaultAccess & {
    readonly watch?: (listener: (event: VaultEvent) => void | Promise<void>) => () => void;
    readonly outcome?: (uid: string) => Promise<VaultCallReply | undefined>;
  };
  /** The agent, by the id its grants are kept under. The person reads `name` when they are asked. */
  readonly agent: { readonly id: string; readonly name?: string };
  /** The task this work belongs to, by your own id. With one, the person can allow something for the rest of it. Call `vault.endTask` when it ends. */
  readonly task?: string | ((call: Call) => string | undefined | Promise<string | undefined>);
  /**
   * Whether the owner started the work a call belongs to. Standing grants
   * count for nothing else, so that a stranger's message can't spend them.
   *
   * - Left out: true when the call's `actor.authority` is a person who is not
   *   `outside`. An agent without an actor always asks.
   * - `true`: every request you give this agent comes from its owner.
   * - A function: its answer is final. Use one when people other than the
   *   owner can give this agent work.
   *
   * With the first two it is still false in a turn that an event started or
   * joined, except when the only events are the late outcomes of the owner's
   * own calls.
   */
  readonly ownerStarted?: boolean | ((call: Call) => boolean | Promise<boolean>);
  /**
   * Where this conversation is, as plain JSON of your own, such as its id. What
   * comes of calls the agent was told to wait for then stays in
   * `vault.untold()`, for a host that has to find the conversation again.
   */
  readonly context?: unknown;
  /** Your own tools that take secrets, from `vaultTool` and `markTool`: the same list `startExecutor` gets. */
  readonly tools?: ReadonlyArray<VaultTool>;
  /** Give the agent `glove_http_request`. Default true. It reaches every public site, with or without a secret. */
  readonly http?: boolean;
  /** Give the agent `glove_vault_sign`, which signs with a saved key. Default false. */
  readonly sign?: boolean;
  /** Which of the tools above, and of the two that list and save, the agent isn't given, by name. It gets them all when left out. */
  readonly withhold?: (tool: string) => boolean;
  /** How long a call waits for the person before the agent goes on with other work. Default 20 seconds. */
  readonly waitMs?: number;
  /**
   * Look for what ended while no program had this agent in memory, and tell the
   * agent before its first turn. Default true. Set it to `false` when the host
   * keeps track of what each agent has yet to hear, and tells it.
   */
  readonly catchUp?: boolean;
}

export interface MountedVault {
  /** The tools it added, and the ones it marked. */
  readonly tools: ReadonlyArray<string>;
  /** Pass on an event of a vault that runs somewhere else, or something from `vault.untold()`. One that isn't for this agent does nothing. */
  tell(news: VaultEvent | Untold): Promise<void>;
  /** Whether the owner started the work of the present turn. A sub-agent's own mount should ask its parent's: `ownerStarted: () => mounted.ownerStarted()`. */
  ownerStarted(call?: ToolCallContext): Promise<boolean>;
  /** Take the tools and the check away again. */
  remove(): void;
}

export function mountVault(glove: IGloveRunnable, options: MountVaultOptions): MountedVault {
  if (!options.access) throw new VaultError("not_set_up", "mountVault needs the vault, or something that forwards to it.");
  if (!options.agent?.id) throw new VaultError("not_set_up", "mountVault needs the agent's id. Grants are kept under it.");
  // Without the check a reference could go into any argument of any tool, and the agent would not learn that nothing replaces it there.
  if (!glove.addToolCallGuard) throw new VaultError("not_set_up", "This Glove can't check tool calls before they run. Use a newer glove-core.");
  return new Mounted(glove, options);
}

const WHY = "Why you need this, in a few words. The person reads it when they are asked.";

const LIST_DESCRIPTION =
  "List the secrets the person saved for you to use: what each is called, where it may be used and which fields it has. You never see a value. "
  + 'To use one, write a reference where the value belongs, in an argument that takes references: {"$vault": "vlt_…", "field": "password"}, '
  + 'or inside a longer text {"$vaultText": ["Bearer ", {"$vault": "vlt_…"}]}. Leave "field" out for the main secret.';

const SAVE_DESCRIPTION =
  "Ask the person to save a secret you need and don't find in the list. They type it on their own device. "
  + "Never ask for a secret in the conversation, and never write one into this call. "
  + "You get the reference at once, and it works as soon as they saved it. You will be told when they did.";

const HTTP_DESCRIPTION =
  "Send an HTTP request. Where a secret belongs, write a reference to a saved one, in a header or in the body, and the real value is put in on the way out. "
  + "A secret only goes to the sites it was saved for. The person may have to allow it first.";

const SIGN_DESCRIPTION =
  "Sign a text with a saved key. You get the signature and the public key, never the key itself. The person sees the text that is signed.";

const FROM_PROGRAM = "Code can't use a saved secret. Make this call yourself, as a call of its own.";

const HTTP_SCHEMA = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], description: "GET when left out." },
    url: { type: "string", description: "The full address, such as https://api.example.com/v1/orders?limit=5." },
    headers: { type: "object", description: "The headers by name.", additionalProperties: { type: "string" } },
    body: {
      description: "A text, or an object that is sent as JSON. With the content-type application/x-www-form-urlencoded an object is sent as a form.",
      anyOf: [{ type: "string" }, { type: "object" }, { type: "array", items: {} }],
    },
  },
  required: ["url"],
  additionalProperties: false,
};

const SIGN_SCHEMA = {
  type: "object",
  properties: {
    key: { type: "string", description: "A reference to the key." },
    data: { type: "string", description: "The exact text to sign." },
  },
  required: ["key", "data"],
  additionalProperties: false,
};

const HTTP_ARGUMENTS = z.strictObject({ method: z.string().optional(), url: z.string(), headers: z.record(z.string(), z.string()).optional(), body: z.unknown().optional() });
const SIGN_ARGUMENTS = z.strictObject({ key: z.string(), data: z.string() });

/** Something the agent was told to wait for. */
interface Awaited {
  /** The tool of a call, or the title of a save. */
  readonly name: string;
  readonly ownerStarted: boolean;
}

/** Such a thing once it is over, with what to say of it. */
interface Over {
  readonly about: string;
  readonly kind: "call.settled" | "save.closed";
  readonly text: string;
  readonly ownerStarted: boolean;
}

class Mounted implements MountedVault {
  readonly tools: ReadonlyArray<string>;
  private readonly glove: IGloveRunnable;
  private readonly options: MountVaultOptions;
  private readonly marks = new Map<string, Marks>();
  private readonly turn = new TurnWatch();
  /** Calls that are with the vault now. */
  private readonly inFlight = new Set<string>();
  /** Outcomes that came before the vault's own answer to the call. */
  private readonly early = new Map<string, VaultCallReply>();
  private readonly calls = new Map<string, Awaited>();
  private readonly saves = new Map<string, Awaited>();
  private recovered: Promise<void> | undefined;
  private caughtUp = false;
  private readonly undo: Array<() => void> = [];

  constructor(glove: IGloveRunnable, options: MountVaultOptions) {
    this.glove = glove;
    this.options = options;
    const { http = true, sign = false, tools = [], withhold, access } = options;
    const given = (name: string): boolean => !withhold?.(name);

    // Everything is worked out before the agent is touched, so that a mistake in one tool leaves it as it was.
    const own: Array<GloveFoldArgs<unknown>> = [];
    if (http && given(HTTP_TOOL)) own.push(this.vaultTool(HTTP_TOOL, HTTP_DESCRIPTION, HTTP_SCHEMA, HTTP_MARKS, HTTP_ARGUMENTS, httpAccess));
    if (sign && given(SIGN_TOOL)) own.push(this.vaultTool(SIGN_TOOL, SIGN_DESCRIPTION, SIGN_SCHEMA, SIGN_MARKS, SIGN_ARGUMENTS, "write"));
    const marked: Array<{ readonly before: Tool<unknown>; readonly after: GloveFoldArgs<unknown> }> = [];
    for (const tool of tools) {
      if (tool.own) {
        if (!given(tool.name)) continue;
        const { description, inputSchema, access } = tool.own;
        own.push(this.vaultTool(tool.name, description, inputJsonSchema(inputSchema), tool.marks, inputSchema, access));
      } else {
        const before = glove.tools.find((entry) => entry.name === tool.name);
        if (!before) throw new VaultError("not_set_up", `The agent has no tool called "${tool.name}" to mark. Add that tool first, then mount the vault.`);
        marked.push({ before, after: this.markedTool(before, tool.marks) });
      }
    }
    const takesKeys = [...this.marks.values()].some((marks) => Object.values(marks).some((mark) => mark.kinds.includes("key")));
    own.unshift(...[this.listTool(), this.saveTool(takesKeys)].filter((tool) => given(tool.name)));

    for (const tool of own) glove.fold(tool);
    for (const { before, after } of marked) glove.replaceTools([before.name], [after]);
    this.tools = [...own, ...marked.map(({ after }) => after)].map((tool) => tool.name);
    this.undo.push(
      () => glove.replaceTools(own.map((tool) => tool.name), []),
      ...marked.map(({ before }) => () => { glove.replaceTools([before.name], [asFoldArgs(before)]); }),
      glove.addToolCallGuard!(({ tool, input, call }) => this.check(tool.name, input, call.program === true)),
      ...(options.catchUp === false ? [] : [glove.addTurnPreparer(() => this.catchUp())]),
      () => glove.removeSubscriber(this.turn),
    );
    glove.addSubscriber(this.turn);
    const stop = access.watch?.((event) => this.tell(event));
    if (stop) this.undo.push(stop);
  }

  remove(): void {
    for (const undo of this.undo.splice(0)) undo();
  }

  // ─── The tools ──────────────────────────────────────────────────────────────

  private listTool(): GloveFoldArgs<unknown> {
    return {
      name: LIST_TOOL,
      description: LIST_DESCRIPTION,
      inputSchema: z.strictObject({}) as z.ZodType<unknown>,
      access: "read",
      do: async () => {
        const items = await this.reach(() => this.options.access.list(this.options.agent.id));
        return { status: "success", data: { items } };
      },
    };
  }

  private saveTool(takesKeys: boolean): GloveFoldArgs<unknown> {
    const kinds = takesKeys ? ["login", "secret", "key"] as const : ["login", "secret"] as const;
    const schema = z.strictObject({
      kind: z.enum(kinds).describe(`login: a username and a password. secret: an API key, a token or a PIN.${takesKeys ? " key: a private key to sign with." : ""}`),
      title: z.string().describe("What the person will recognise it by, such as Airline."),
      origins: z.array(z.string()).optional().describe("The sites it is for, such as https://api.example.com."),
      tools: z.array(z.string()).optional().describe("The tools it is for, by name, when it isn't for a site."),
      username: z.string().optional().describe("For a login, when you know it."),
    });
    return {
      name: SAVE_TOOL,
      description: SAVE_DESCRIPTION,
      jsonSchema: inputJsonSchema(schema),
      access: "write",
      do: async (input, _display, _glove, _signal, _selection, call) => {
        const checked = schema.safeParse(input);
        if (!checked.success) {
          // What is wrong may be the secret itself, so nothing of the arguments is repeated.
          return failure("malformed", "Give the kind, the title and where it will be used, and nothing else. Never write the secret itself: the person types it.");
        }
        try {
          const { access, agent, context } = this.options;
          const { id } = await access.requestSave({ agent: agent.id, ...checked.data, ...(context === undefined ? {} : { context }) });
          this.saves.set(id, { name: checked.data.title, ownerStarted: await this.ownerStarted(call) });
          return {
            status: "success",
            data: { state: "asked", title: checked.data.title, reference: { $vault: id }, message: "The person has been asked. The reference works once they saved it, and you will be told." },
          };
        } catch (error) {
          if (!isVaultError(error)) throw unreachable();
          return failure(error.code, error.message);
        }
      },
    };
  }

  /** A tool whose calls run in the executor, all of them. */
  private vaultTool(
    name: string, description: string, schema: Record<string, unknown>, marks: Marks, args: z.ZodType, access: GloveFoldArgs<unknown>["access"],
  ): GloveFoldArgs<unknown> {
    this.marks.set(name, marks);
    const { jsonSchema, asks } = withPurpose(markSchema(schema, marks));
    return {
      name, description, jsonSchema, access,
      do: async (input, _display, _glove, signal, _selection, call) => {
        const { purpose, rest } = asks ? takePurpose(input) : { purpose: undefined, rest: input };
        return this.ask(name, rest, marks, args, purpose, signal, call);
      },
    };
  }

  /** A tool the agent has already. Only calls with a reference go to the executor; every other one runs as it did. */
  private markedTool(tool: Tool<unknown>, marks: Marks): GloveFoldArgs<unknown> {
    this.marks.set(tool.name, marks);
    const { jsonSchema, asks } = withPurpose(markSchema(getToolJsonSchema(tool), marks));
    return {
      ...asFoldArgs(tool),
      inputSchema: undefined,
      jsonSchema,
      do: async (input, _display, _glove, signal, selection, call) => {
        const { purpose, rest } = asks ? takePurpose(input) : { purpose: undefined, rest: input };
        const read = readArguments(rest, marks);
        if (!read.ok || read.references.length) return this.ask(tool.name, rest, marks, tool.input_schema, purpose, signal, call);
        const checked = tool.input_schema ? await checkArguments(tool.input_schema, rest) : { ok: true as const, args: rest };
        return checked.ok ? tool.run(checked.args, undefined, signal, selection, call) : failure("malformed", checked.message);
      },
    };
  }

  // ─── A call ─────────────────────────────────────────────────────────────────

  private async ask(
    tool: string, input: unknown, marks: Marks, schema: z.ZodType | undefined, purpose: string | undefined, signal: AbortSignal | undefined, call: Call,
  ): Promise<ToolResultData> {
    const read = readArguments(input, marks);
    if (!read.ok) return failure(read.code, read.message);
    const checked = schema ? await checkArguments(schema, read.args) : read;
    if (!checked.ok) return failure("malformed", checked.message);

    const { access, agent, task, context, waitMs } = this.options;
    const uid = call?.uid ?? `run_${toBase64url(randomBytes(12))}`;
    const ownerStarted = await this.ownerStarted(call);
    const belongsTo = typeof task === "function" ? await task(call) : task;
    this.inFlight.add(uid);
    try {
      let reply = await this.reach(() => access.call({
        tool, args: checked.args, marks, agent, uid, ownerStarted,
        ...(belongsTo === undefined ? {} : { task: belongsTo }), ...(purpose === undefined ? {} : { purpose }), ...(context === undefined ? {} : { context }),
      }, { ...(waitMs === undefined ? {} : { waitMs }), ...(signal ? { signal } : {}) }));
      // Nothing may come between this and `finally`, or an outcome in between would be lost.
      const early = this.early.get(uid);
      if (isPending(reply) && early) reply = early;
      if (isPending(reply)) this.calls.set(uid, { name: tool, ownerStarted });
      return resultOf(reply, uid);
    } finally {
      this.inFlight.delete(uid);
      this.early.delete(uid);
    }
  }

  async ownerStarted(call?: ToolCallContext): Promise<boolean> {
    const { ownerStarted } = this.options;
    if (typeof ownerStarted === "function") return await ownerStarted(call) === true;
    if (this.turn.outside) return false;
    if (ownerStarted !== undefined) return ownerStarted === true;
    const authority = call?.actor?.authority;
    return authority?.kind === "person" && authority.outside !== true;
  }

  /** The vault may be in another process. Its error's text may name machines and is not for the agent. Glove tries again with the same uid, which never uses a secret twice. */
  private async reach<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      throw unreachable();
    }
  }

  /** Asked about every call of every tool, before it runs. */
  private async check(tool: string, input: unknown, program: boolean): Promise<{ readonly message: string; readonly data: { readonly code: VaultErrorCode } } | undefined> {
    const read = readArguments(input, this.marks.get(tool) ?? {});
    // What a program passes on may come from a page or an email. Only what the agent wrote itself counts.
    if (read.ok) return program && read.references.length ? { message: FROM_PROGRAM, data: { code: "not_accepted" } } : undefined;
    const { item, code, message } = read;
    if (code === "not_accepted" && item !== undefined) {
      const items = await this.options.access.list(this.options.agent.id).catch(() => []);
      if (items.some((entry) => entry.id === item && entry.kind === "card")) return { message: sentenceFor("pay_only"), data: { code: "pay_only" } };
    }
    return { message, data: { code } };
  }

  // ─── Late outcomes ──────────────────────────────────────────────────────────

  async tell(news: VaultEvent | Untold): Promise<void> {
    await this.emit(await this.over(news), "wake");
  }

  /** What is over, when the agent waits for it. Whoever asks tells it, so nobody is given it a second time. */
  private async over(news: VaultEvent | Untold): Promise<Over | undefined> {
    if ("about" in news) {
      return news.about === "save" ? this.saveIsOver(news.id, news.saved) : this.callIsOver(news.id, news.agent, news.reply, true);
    }
    if (news.type === "call.settled") return this.callIsOver(news.uid, news.agent, news.reply, news.late);
    if (news.type === "save.closed") return this.saveIsOver(news.id, news.saved);
    return undefined;
  }

  private async callIsOver(uid: string, agent: string, reply: VaultCallReply, late: boolean): Promise<Over | undefined> {
    if (agent !== this.options.agent.id) return undefined;
    if (this.inFlight.has(uid)) {
      this.early.set(uid, reply);
      return undefined;
    }
    if (late) await this.recover();
    return this.takeCall(uid, reply);
  }

  private async saveIsOver(id: string, saved: boolean): Promise<Over | undefined> {
    if (!this.saves.has(id)) await this.recover();
    return this.takeSave(id, saved);
  }

  private takeCall(uid: string, reply: VaultCallReply): Over | undefined {
    const call = this.calls.get(uid);
    if (!call) return undefined;
    this.calls.delete(uid);
    return { about: uid, kind: "call.settled", ownerStarted: call.ownerStarted, text: outcomeText({ about: "call", id: uid, tool: call.name, reply }) };
  }

  private takeSave(id: string, saved: boolean): Over | undefined {
    const save = this.saves.get(id);
    if (!save) return undefined;
    this.saves.delete(id);
    return { about: id, kind: "save.closed", ownerStarted: save.ownerStarted, text: outcomeText({ about: "save", id, title: save.name, saved }) };
  }

  private async emit(over: Over | undefined, whenIdle: "wake" | "defer"): Promise<void> {
    if (!over) return;
    // The end of the id is random, so that nobody outside can send an event that passes for one of these.
    const id = `vault:${over.about}:${toBase64url(randomBytes(12))}`;
    if (over.ownerStarted) this.turn.fromOwner(id);
    await this.glove.emitEvent({ id, source: "vault", kind: over.kind, content: over.text, whenIdle });
  }

  /** Before the first turn after a start: tell the agent what came of things it was told to wait for by a process that is gone. */
  private async catchUp(): Promise<void> {
    if (this.caughtUp) return;
    this.caughtUp = true;
    await this.recover();
    const { access, agent } = this.options;
    for (const uid of [...this.calls.keys()]) {
      const reply = await access.outcome?.(uid).catch(() => undefined);
      if (reply) await this.emit(this.takeCall(uid, reply), "defer");
    }
    if (!this.saves.size) return;
    // Only a save that was made can be told from here. One that was declined can't be told from one that is still open.
    for (const { id } of await access.list(agent.id).catch(() => [])) await this.emit(this.takeSave(id, true), "defer");
  }

  /** Find what the agent was told to wait for in its own conversation, which outlives the process. Once is enough: from then on this object knows. */
  private recover(): Promise<void> {
    this.recovered ??= this.glove.store.getMessages().then((messages) => {
      // Outcomes name what they are about, and come in messages the agent didn't write.
      const told = messages.filter((message) => message.sender === "user").map((message) => JSON.stringify([message.text, message.content])).join("\n");
      for (const { tool_name, result } of messages.flatMap((message) => message.tool_results ?? [])) {
        const data = readData(result.data);
        if (data?.state === "release_pending" && typeof data.call === "string" && !told.includes(data.call) && !this.calls.has(data.call)) {
          this.calls.set(data.call, { name: tool_name, ownerStarted: false });
        }
        const id = data?.state === "asked" && isPlainObject(data.reference) ? data.reference.$vault : undefined;
        if (typeof id === "string" && !told.includes(id) && !this.saves.has(id)) this.saves.set(id, { name: String(data?.title ?? ""), ownerStarted: false });
      }
    }).catch(() => {});
    return this.recovered;
  }
}

/** A result's data as this module wrote it. A store may keep it as text. */
function readData(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== "string") return isPlainObject(data) ? data : undefined;
  try {
    const read = JSON.parse(data) as unknown;
    return isPlainObject(read) ? read : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether something from outside is in the present turn. A turn that events
 * started counts as such until it turns out that each of them is the late
 * outcome of a call in the owner's own work.
 */
class TurnWatch implements SubscriberAdapter {
  outside = false;
  private suspended = false;
  private readonly own = new Set<string>();

  fromOwner(id: string): void {
    this.own.add(id);
  }

  async record(type: string, data: unknown): Promise<void> {
    const event = data as { readonly trigger?: string; readonly status?: string; readonly ids?: ReadonlyArray<string>; readonly phase?: string };
    if (type === "turn_start") {
      // A resumed turn goes on with whatever was in it. When this process didn't see it stop, nobody knows what that was.
      if (event.trigger !== "resume") this.outside = event.trigger !== "request";
      else if (!this.suspended) this.outside = true;
      this.suspended = false;
    } else if (type === "turn_end") {
      this.suspended = event.status === "suspended";
    } else if (type === "event_injected") {
      const allOwn = (event.ids ?? []).every((id) => this.own.has(id));
      this.outside = event.phase === "wake" ? !allOwn : this.outside || !allOwn;
      for (const id of event.ids ?? []) this.own.delete(id);
    } else if (type === "inbox_injected") {
      this.outside = true;
    }
  }
}

// ─── Small things ─────────────────────────────────────────────────────────────

/** Whether a request changes something on the site it goes to, as far as its method says. */
function httpAccess(input: unknown): "read" | "write" {
  const method = isPlainObject(input) ? input.method ?? "GET" : undefined;
  return typeof method === "string" && ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "read" : "write";
}

function resultOf(reply: VaultCallReply, uid: string): ToolResultData {
  if (reply.ok) return { status: "success", data: reply.result ?? null };
  // Not an error: the agent did nothing wrong, and there is nothing to repeat. The outcome will name the same call.
  if (reply.code === "release_pending") {
    return { status: "success", data: { state: reply.code, call: uid, message: reply.message, ...(reply.release ? { release: reply.release } : {}) } };
  }
  return failure(reply.code, reply.message);
}

function failure(code: string, message: string): ToolResultData {
  return { status: "error", data: { code }, message };
}

function isPending(reply: VaultCallReply): boolean {
  return !reply.ok && reply.code === "release_pending";
}

function unreachable(): Error {
  return new Error("The vault can't be reached now.");
}

function inputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
}

/** Add `purpose` to a tool's arguments, unless it has one of its own or its arguments aren't plain names. */
function withPurpose(schema: Record<string, unknown>): { readonly jsonSchema: Record<string, unknown>; readonly asks: boolean } {
  if (!isPlainObject(schema.properties) || Object.hasOwn(schema.properties, "purpose")) return { jsonSchema: schema, asks: false };
  return { jsonSchema: { ...schema, properties: { ...schema.properties, purpose: { type: "string", description: WHY } } }, asks: true };
}

function takePurpose(input: unknown): { readonly purpose: string | undefined; readonly rest: unknown } {
  if (!isPlainObject(input)) return { purpose: undefined, rest: input };
  const { purpose, ...rest } = input;
  return { purpose: typeof purpose === "string" && purpose.trim() ? purpose : undefined, rest };
}

/** A registered tool as the arguments that would fold it again. */
function asFoldArgs(tool: Tool<unknown>): GloveFoldArgs<unknown> {
  const { include, group, generateSummary } = tool;
  return {
    name: tool.name, description: tool.description, inputSchema: tool.input_schema, jsonSchema: tool.jsonSchema,
    requiresPermission: tool.requiresPermission, rememberPermission: tool.rememberPermission, access: tool.access, redact: tool.redact, unAbortable: tool.unAbortable, deferred: tool.deferred,
    ...(include ? { include: (_tool, context) => include(context) } : {}),
    ...(group ? { group: group as ToolGroup } : {}),
    ...(generateSummary ? { generateToolSummary: generateSummary } : {}),
    do: (input, _display, _glove, signal, selection, call) => tool.run(input, undefined, signal, selection, call),
  };
}
