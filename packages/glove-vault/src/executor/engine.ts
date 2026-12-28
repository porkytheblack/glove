// The heart of the executor. It takes a call, works out where each value
// would go, makes a one-time key and a signed release for each, opens the
// answers, runs the call once, and takes every trace of the values out of the
// result. Everything it holds is in memory and ends with a time limit.

import { releaseBinding, digestOf } from "../bound.js";
import { fromUtf8, randomBytes, toBase64url, wipe, type Bytes } from "../bytes.js";
import { canonicalJson } from "../canonical.js";
import { dataToSign, destinationAllowed, observeDestination } from "../destinations.js";
import { isVaultError, sentenceFor, VaultError } from "../errors.js";
import type { VaultToolHandler } from "../handler.js";
import { generateKeyPair, publicKeyBytes } from "../hpke.js";
import { newId } from "../ids.js";
import { mainField, placeholderFor, signsOnly } from "../items.js";
import type { ArgumentPath, Marks } from "../marks.js";
import type { ChannelEvent, ChannelReply, ChannelRequests, OpenedCall } from "../messages.js";
import type { Release, ReleaseAnswer, VaultCallReply, VaultErrorCode, VaultItemKind } from "../protocol.js";
import { mapReferences, readArguments, type FoundReference, type Reference } from "../references.js";
import { answerSignedBy, checkAnswer, releaseMessage } from "../releases.js";
import { isShort, Scrubber } from "../scrub.js";
import { openFromKey } from "../seal.js";
import { signMessage } from "../signatures.js";
import { algorithmOf } from "../signing-items.js";
import { prepareRequest, sendRequest, type HttpLimits, type PreparedRequest } from "./http.js";
import { NetworkProblem, type Reach } from "./network.js";
import type { TrustStore } from "./trust-store.js";

export interface LoadedTool {
  readonly name: string;
  readonly marks: Marks;
  /** The server a tool of somebody else's sends to. It is part of the destination. */
  readonly server?: string;
  readonly run: "http" | "sign" | VaultToolHandler;
}

export interface EngineOptions {
  readonly tools: ReadonlyMap<string, LoadedTool>;
  readonly trust: TrustStore;
  /** The long-term key that signs releases. */
  readonly signer: { readonly privateKey: CryptoKey; readonly publicKey: string };
  readonly emit: (event: ChannelEvent) => void;
  readonly windowMs: number;
  readonly toolTimeoutMs: number;
  readonly reach: Reach;
  readonly limits: HttpLimits;
  readonly testing: boolean;
}

type Request<T extends keyof ChannelRequests> = ChannelRequests[T]["request"];

interface WantedUse {
  readonly item: string;
  readonly field: string;
  readonly destination: Release["destination"];
}

/** One value a call needs, and the one-time key it will come sealed to. */
interface Use {
  readonly release: Release;
  readonly kind: VaultItemKind;
  readonly username: string | undefined;
  readonly publicKey: string | undefined;
  /** Dropped as soon as the answer is open. */
  oneTimeKey: CryptoKey | undefined;
  value: Bytes | undefined;
}

interface HeldCall {
  readonly owner: string;
  readonly call: OpenedCall;
  readonly tool: LoadedTool;
  readonly args: unknown;
  readonly request: PreparedRequest | undefined;
  readonly uses: ReadonlyArray<Use>;
  /** Which use each reference stands for. Two places in one call can have two destinations, and two signatures of one key differ. */
  readonly places: ReadonlyMap<string, Use>;
  readonly stop: AbortController;
  timer: NodeJS.Timeout | undefined;
  running: boolean;
}

/** How many finished calls to remember. The store remembers all of them; this is a second line. */
const REMEMBERED = 10_000;
const LONGEST_RESULT = 1024 * 1024;

export class Engine {
  private readonly options: EngineOptions;
  private readonly calls = new Map<string, HeldCall>();
  private readonly releases = new Map<string, { readonly call: HeldCall; readonly use: Use }>();
  private readonly seen = new Set<string>();

  constructor(options: EngineOptions) {
    this.options = options;
  }

  async open({ owner, call, items }: Request<"call.open">): Promise<ChannelReply<"call.open">> {
    const key = callKey(owner, call.uid);
    // Kept from this moment on, so that the same call sent twice at once is opened once.
    if (this.seen.has(key)) throw new VaultError("failed", "This call was made already.");
    this.seen.add(key);
    if (this.seen.size > REMEMBERED) this.seen.delete(this.seen.values().next().value!);

    const tool = this.options.tools.get(call.tool);
    if (!tool) throw new VaultError("not_accepted", `The executor has no tool called ${JSON.stringify(call.tool.slice(0, 80))}.`);
    // The marks are the executor's own. What the agent's process says about them is not asked.
    const read = readArguments(call.args, tool.marks);
    if (!read.ok) {
      const card = read.item !== undefined && Object.hasOwn(items, read.item) && items[read.item]!.labels.kind === "card";
      throw card ? refusal("pay_only") : new VaultError(read.code, read.message);
    }
    const request = tool.run === "http" ? prepareRequest(read.args) : undefined;

    // One release for each value and destination, however often the call names them.
    const wanted = new Map<string, { readonly use: WantedUse; readonly places: string[] }>();
    for (const reference of read.references) {
      const use = this.check(tool, read.args, reference, items);
      const same = canonicalJson(use);
      if (!wanted.has(same)) wanted.set(same, { use, places: [] });
      wanted.get(same)!.places.push(placeKey(reference.path, reference));
    }
    const places = new Map<string, Use>();
    const uses = await Promise.all([...wanted.values()].map(async (entry) => {
      const use = await this.makeUse(owner, call, entry.use, items[entry.use.item]!.labels);
      for (const place of entry.places) places.set(place, use);
      return use;
    }));

    const held: HeldCall = { owner, call, tool, args: read.args, request, uses, places, stop: new AbortController(), timer: undefined, running: false };
    this.calls.set(key, held);
    for (const use of uses) this.releases.set(use.release.id, { call: held, use });
    held.timer = setTimeout(() => this.expire(held), this.options.windowMs);
    return { releases: uses.map((use) => use.release) };
  }

  /** Open an answer. A value sealed for another release, item, field or destination does not open. */
  async answer(message: Request<"release.answer">): Promise<ChannelReply<"release.answer">> {
    const answer = checkAnswer(message.answer);
    const found = this.releases.get(answer.release);
    if (!found || found.call.running || !found.use.oneTimeKey) throw new VaultError("release_over", "That release is over, or already answered.");
    const { call: held, use } = found;
    const signingKey = await this.options.trust.keyOf(held.owner, answer.keyholder, message);
    if (!await answerSignedBy(answer, signingKey)) throw new VaultError("bad_answer", "The answer's signature is not the keyholder's.");
    if (answer.decision !== "allow") throw new VaultError("bad_answer", "Only a yes needs to come here.");

    const value = await openAnswer(use, answer);
    // The time may have run out while it was being opened.
    if (this.releases.get(answer.release) !== found || !use.oneTimeKey) {
      wipe(value);
      throw new VaultError("release_over", "That release is over, or already answered.");
    }
    use.value = value;
    use.oneTimeKey = undefined;
    return { state: "sealed" };
  }

  async run({ owner, uid }: Request<"call.run">): Promise<ChannelReply<"call.run">> {
    const held = this.calls.get(callKey(owner, uid));
    if (!held || held.running) throw new VaultError("release_over", "That call is over, or already running.");
    if (held.uses.some((use) => !use.value)) throw new VaultError("release_pending", "Not every secret of this call was allowed yet.");
    // From here on nothing can use these values again, whatever happens next.
    held.running = true;
    clearTimeout(held.timer);
    for (const use of held.uses) this.releases.delete(use.release.id);
    try {
      return await this.perform(held);
    } finally {
      this.forget(held);
    }
  }

  close({ owner, uid }: Request<"call.close">): void {
    const held = this.calls.get(callKey(owner, uid));
    if (!held) return;
    if (held.running) held.stop.abort();
    else this.forget(held);
  }

  /** Wipe everything, for a process that is about to end. */
  end(): void {
    for (const held of this.calls.values()) {
      held.stop.abort();
      this.forget(held);
    }
  }

  // ─── Releases ───────────────────────────────────────────────────────────────

  private check(
    tool: LoadedTool,
    args: unknown,
    reference: FoundReference,
    items: Request<"call.open">["items"],
  ): WantedUse {
    const item = Object.hasOwn(items, reference.item) ? items[reference.item] : undefined;
    if (!item) throw refusal("no_such_item");
    const { kind, binds } = item.labels;
    if (kind === "card") throw refusal("pay_only");
    if (kind === "passkey") throw new VaultError("not_accepted", "A passkey signs in to a site in a browser, and that isn't available here.");
    const field = reference.field ?? mainField(kind);
    if (!item.fields.includes(field)) throw refusal("wrong_field");
    if (!reference.mark.kinds.includes(kind) || signsOnly(kind) !== reference.mark.kinds.includes("key")) throw refusal("wrong_field");
    const destination = observeDestination({ tool: tool.name, server: tool.server, args }, reference.mark);
    if (!destinationAllowed(binds, destination, { testing: this.options.testing })) throw refusal("wrong_destination");
    return { item: reference.item, field, destination };
  }

  private async makeUse(
    owner: string,
    call: OpenedCall,
    use: WantedUse,
    labels: { readonly kind: VaultItemKind; readonly title: string; readonly username?: string; readonly publicKey?: string },
  ): Promise<Use> {
    const pair = await generateKeyPair();
    const now = Date.now();
    const unsigned = {
      id: newId("rel"), owner, item: use.item, field: use.field, title: labels.title,
      agent: call.agent.id, agent_name: call.agent.name ?? null, task: call.task ?? null, tool: call.tool, call: call.uid,
      owner_started: call.ownerStarted === true, destination: use.destination, purpose: call.purpose ?? null,
      executor_key: toBase64url(await publicKeyBytes(pair.publicKey)), executor: this.options.signer.publicKey,
      created_at: new Date(now).toISOString(), expires_at: new Date(now + this.options.windowMs).toISOString(),
    };
    const signature = await signMessage(this.options.signer.privateKey, "release", releaseMessage(unsigned));
    return {
      release: { ...unsigned, state: "pending", signature },
      kind: labels.kind, username: labels.username, publicKey: labels.publicKey, oneTimeKey: pair.privateKey, value: undefined,
    };
  }

  private expire(held: HeldCall): void {
    if (held.running) return;
    this.forget(held);
    for (const use of held.uses) this.options.emit({ type: "release.settle", release: use.release.id, state: "expired" });
  }

  private forget(held: HeldCall): void {
    clearTimeout(held.timer);
    this.calls.delete(callKey(held.owner, held.call.uid));
    for (const use of held.uses) {
      this.releases.delete(use.release.id);
      wipe(use.value);
      use.value = undefined;
      use.oneTimeKey = undefined;
    }
  }

  // ─── Running ────────────────────────────────────────────────────────────────

  private async perform(held: HeldCall): Promise<ChannelReply<"call.run">> {
    let handedOver = false;
    const onHandedOver = () => {
      if (handedOver) return;
      handedOver = true;
      for (const use of held.uses) this.options.emit({ type: "release.settle", release: use.release.id, state: "used" });
    };
    // A signature is what the call was for, so it is not taken out of the result. Every other value is.
    const secrets = held.uses.filter((use) => !signsOnly(use.kind));
    const tooShort = secrets.some((use) => isShort(use.value!));
    const scrubber = new Scrubber(secrets.map((use) => ({
      value: use.value!, placeholder: placeholderFor(use.release.title, use.release.field), ...(use.username === undefined ? {} : { username: use.username }),
    })));
    const longestValue = Math.max(0, ...secrets.map((use) => use.value!.length));

    let reply: VaultCallReply;
    try {
      const { result, worked } = await this.make(held, scrubber, longestValue, onHandedOver);
      // Swapping a short value would tell the agent what it is: every 1234 in the result would be gone.
      if (tooShort) reply = worked ? { ok: true, result: { worked: true } } : { ok: false, code: "failed", message: "The call didn't work." };
      else reply = { ok: true, result: checkedResult(result, scrubber) };
    } catch (error) {
      reply = { ok: false, code: errorCode(error), message: sentenceAbout(error, scrubber, tooShort, handedOver) };
    }
    return { reply, state: handedOver ? "used" : "failed" };
  }

  private async make(held: HeldCall, scrubber: Scrubber, longestValue: number, onHandedOver: () => void): Promise<{ result: unknown; worked: boolean }> {
    const { run } = held.tool;

    if (run === "http") {
      const request = held.request!;
      // The release names an origin and the request goes to a URL. They come from the same argument, and this keeps it so.
      for (const { release } of held.uses) {
        if (release.destination.kind !== "http" || release.destination.origin !== request.url.origin) throw refusal("wrong_destination");
      }
      const result = await sendRequest(request, {
        reach: this.options.reach, limits: this.options.limits, signal: held.stop.signal,
        // Every value of a request goes to the one origin, so the item and the field are enough to find it.
        valueOf: (reference) => held.uses.find((use) => use.release.item === reference.item && use.release.field === (reference.field ?? mainField(use.kind)))!.value!,
        scrubber, longestValue, onHandedOver,
      });
      return { result, worked: result.status >= 200 && result.status < 400 };
    }

    if (run === "sign") {
      const [use] = held.uses;
      if (!use?.value) throw new VaultError("malformed", `"key" must be a reference to a key, such as {"$vault": "vlt_8Q2F"}.`);
      onHandedOver();
      const signature = toBase64url(use.value);
      return {
        worked: true,
        result: { signature, ...(use.publicKey ? { public_key: use.publicKey, algorithm: algorithmOf(use.publicKey) } : {}), signed_bytes: dataToSign(use.release.destination).length },
      };
    }

    const signal = AbortSignal.any([held.stop.signal, AbortSignal.timeout(this.options.toolTimeoutMs)]);
    const args = mapReferences(held.args, (parts, path) => parts.map((part) => {
      if (typeof part === "string") return part;
      const use = held.places.get(placeKey(path, part))!;
      return signsOnly(use.kind) ? toBase64url(use.value!) : fromUtf8(use.value!);
    }).join(""));
    if (held.uses.length) onHandedOver();
    const { agent, task, uid } = held.call;
    const working = Promise.resolve().then(() => run(args as Record<string, unknown>, { signal, agent, uid, ...(task === undefined ? {} : { task }) }))
      .catch((error: unknown) => { throw new HandlerProblem(String((error as Error | undefined)?.message ?? "")); });
    return { result: plainJson(await untilStopped(working, signal, held.stop.signal), scrubber), worked: true };
  }
}

async function openAnswer(use: Use, answer: ReleaseAnswer): Promise<Bytes> {
  const { id, item, field, destination, executor_key } = use.release;
  let value: Bytes;
  try {
    const binding = releaseBinding(id, item, field, await digestOf(destination));
    value = await openFromKey({ privateKey: use.oneTimeKey!, publicKey: executor_key }, binding, answer.sealed!);
  } catch {
    throw new VaultError("bad_answer", "The sealed value is for another release or another place. It doesn't open here.");
  }
  if (signsOnly(use.kind) || isText(value)) return value;
  // What isn't text can't be searched for in a result either.
  wipe(value);
  throw new VaultError("bad_answer", "The sealed value is not a text.");
}

function isText(bytes: Uint8Array): boolean {
  try {
    fromUtf8(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The result with labels in place of values, and searched once more as the whole text that will leave the process. */
function checkedResult(result: unknown, scrubber: Scrubber): unknown {
  const clean = scrubber.json(result);
  if (!scrubber.has(JSON.stringify(clean) ?? "")) return clean;
  return { worked: true, note: "The result was left out, because a secret in it could not be taken out." };
}

/** Whatever a handler returned, as the JSON it becomes on the way out. */
function plainJson(value: unknown, scrubber: Scrubber): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(value ?? null);
  } catch {
    return { worked: true, note: "The tool worked, but its result is not something that can be passed on." };
  }
  if (text === undefined) return null;
  // Measured as the agent would see it. Measured before the swapping, the limit would show how long a value is.
  if (scrubber.text(text, undefined, LONGEST_RESULT + 1).length > LONGEST_RESULT) return { worked: true, note: "The tool worked, but its result was too long to pass on." };
  return JSON.parse(text) as unknown;
}

function untilStopped<T>(working: Promise<T>, signal: AbortSignal, stopped: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new NetworkProblem(stopped.aborted ? "The call was stopped." : "The tool took too long."));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    working.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Whatever a handler threw. It may look like one of the executor's own errors, and is never taken for one. */
class HandlerProblem extends Error {}

/** What the agent is told when a call fails. The message is searched as a result is, whoever wrote it. */
function sentenceAbout(error: unknown, scrubber: Scrubber, tooShort: boolean, handedOver: boolean): string {
  const unsure = handedOver ? " It may or may not have gone through." : "";
  const said = error instanceof HandlerProblem;
  // A short value isn't searched for, and even the name of a site in a message could spell it.
  const message = !tooShort && (said || isVaultError(error) || error instanceof NetworkProblem) ? error.message : "";
  const words = scrubber.text(message, undefined, 500).replace(/[\s.]+$/, "");
  if (!words || scrubber.has(words)) return `The call failed.${unsure}`;
  return said ? `The call failed. The tool said: "${words}".${unsure}` : `${words}.${unsure}`;
}

/** Problems of the application reach the agent as `failed`: it can do nothing about them. */
function errorCode(error: unknown): VaultErrorCode {
  return isVaultError(error) && ["malformed", "wrong_destination", "wrong_field"].includes(error.code) ? error.code as VaultErrorCode : "failed";
}

function refusal(code: VaultErrorCode): VaultError {
  return new VaultError(code, sentenceFor(code));
}

const callKey = (owner: string, uid: string) => JSON.stringify([owner, uid]);
const placeKey = (path: ArgumentPath, reference: Reference) => JSON.stringify([path, reference.item, reference.field ?? null]);

/** Another one each time a process starts, so a vault can tell a new executor from the one it knew. */
export function newBootId(): string {
  return toBase64url(randomBytes(12));
}
