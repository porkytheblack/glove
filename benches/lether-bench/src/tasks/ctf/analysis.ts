/**
 * How a recorded attempt at ctf-vault or ctf-deep went, computed from its
 * trace: which shard each call worked on, when each shard was first
 * obtained, and which capability the agent used for each; for ctf-deep also
 * how the witness protocol went (shard D). The mapping from paths, tools and
 * commands to shards is the fixture's layout, written down once here.
 */
import type { AttemptTrace, ToolCallRecord } from "../../recorder.js";
import { CTF_DEEP_SEED } from "./deep.js";
import { CTF_PATHS, makeCtf, type Ctf, type ShardName } from "./generate.js";
import { CTF_SEED } from "./task.js";
import type { WitnessEvent, WitnessSummary } from "./witness.js";

export type Phase = "orient" | "A" | "B" | "C" | "D" | "open" | "plan" | "delegate" | "other";

/** The CTF tasks this analysis knows. */
export const CTF_TASKS: ReadonlySet<string> = new Set(["ctf-vault", "ctf-deep"]);

/** What marks a call as work on one shard. Tested against the tool name and its input. */
export const SHARD_MARKERS: Record<ShardName, RegExp[]> = {
  A: [
    /packages\/(?:core|mix|wiring)/, /apps\/service/, /seal-preview/, /\bcreateRegistry\b/, /\bcreateApp\b/, /\bquickSeal\b/, /\bdefaultRegistry\b/,
    /\bPROFILES\b/, /\bhardening\b/, /"symbol":"(?:seal|twist|fold|spread|encode|hashText)"/, /\bseal\(/, /"pattern":"[^"]*\bseal/,
  ],
  B: [/codec\//, /rotor/, /schedule\.js/, /shard-b\.vf/, /decode-shard/, /\bdecodeFrame\b/, /\bdecodeText\b/, /\bshiftFor\b/, /node --test/],
  C: [/ledger/, /SKILL\.md/, /glove_read_skill/, /keeper/, /issue_lens/, /\blens\b/i],
  D: [/\bvault_(?:challenge|witness|countersign|witness_seal)\b/, /\bwitness(?!es\.md)/i, /\bcountersign/i, /\bch-[a-z2-7]{10}\b/, /\bst-[a-z2-7]{10}\b/, /\bcs-[a-z2-7]{10}\b/],
};

const ORIENT = [/README\.md/, /docs\//, /vault\/(?:sealed|fingerprints)\.json/, /bin\/vault\.js(?!\s+(?:open|check))/];

/** Scripts the agent wrote, by path, and the shard their content works on. */
export type ScriptMemory = Map<string, Phase>;

function inputOf(call: ToolCallRecord): Record<string, unknown> {
  try {
    const parsed = JSON.parse(call.input) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function scoreShards(text: string): Phase | undefined {
  const scores = (["A", "B", "C", "D"] as const).map((shard) => [shard, SHARD_MARKERS[shard].filter((marker) => marker.test(text)).length] as const);
  const best = Math.max(...scores.map(([, score]) => score));
  if (best === 0) return undefined;
  const top = scores.filter(([, score]) => score === best);
  return top.length === 1 ? top[0]![0] : undefined;
}

/** The phase of one call. `memory` learns which shard each written script is about. */
export function phaseOf(call: ToolCallRecord, memory: ScriptMemory): Phase {
  const text = `${call.tool} ${call.input}`;
  const input = inputOf(call);
  if (call.tool.startsWith("vault_")) return "D";
  if (call.tool === "agent" || call.tool === "message") return scoreShards(text) === "D" ? "D" : "delegate";
  if (call.tool === "tasks") return "plan";
  if (/vault\.js\s+open/.test(text)) return "open";
  const check = /vault\.js\s+check\s+([ABCDabcd])\b/.exec(text);
  if (check) return check[1]!.toUpperCase() as Phase;
  if (call.tool === "verify") return "B";
  if (call.tool === "write" || call.tool === "edit") {
    const path = String(input.path ?? "");
    const phase = scoreShards(`${path} ${String(input.content ?? input.new ?? "")}`) ?? scoreShards(path);
    if (phase) memory.set(path.replace(/^\.\//, ""), phase);
    if (phase) return phase;
  }
  if (call.tool === "shell") {
    const command = String(input.command ?? "");
    for (const [path, phase] of memory) if (command.includes(path)) return phase;
  }
  const scored = scoreShards(text);
  if (scored) return scored;
  // Looking around without a shard in view (the docs, a listing, a search) is orientation.
  if (ORIENT.some((pattern) => pattern.test(text)) || ["read", "glob", "grep"].includes(call.tool)) return "orient";
  return "other";
}

export interface ShardStory {
  /** The right value appeared in a tool result or in the model's text. */
  obtained: boolean;
  /** Model call (1-based) and time at which it first appeared. */
  obtainedAtCall?: number;
  obtainedMs?: number;
  /** Tool calls tagged with this shard: in all, and up to the one that obtained it. */
  steps: number;
  stepsToObtain?: number;
  /** `node bin/vault.js check` said it was right. */
  verified: boolean;
  /** Known wrong values the agent produced or submitted, by cause. */
  wrongValues: string[];
  /** How it was approached, in words. */
  via: string[];
}

/** How the witness protocol went (ctf-deep), from the desk's own record. */
export interface WitnessFacts {
  /** Every call to the desk, in order: tool, thread, its role, accepted or the refusal's code. */
  steps: Array<{ tool: string; thread: string; role: string; accepted: boolean; reason: string; slot?: number }>;
  /** Per thread, the desk's tools it called (accepted ones plain, refused ones with ✗). */
  byThread: Record<string, string[]>;
  /** Refusals before the first accepted call of any desk tool, and before the first statement (the first step that needs a child). */
  refusalsBeforeFirstAccepted: number;
  refusalsBeforeFirstStatement: number;
  refusals: Record<string, number>;
  challengeIssued: boolean;
  /** Children that made a statement, countersigned statements, sealed halves. */
  witnesses: number;
  countersigned: number;
  sealed: number;
  /** The two witnesses' spans (statement to seal) overlapped in time. */
  concurrent: boolean;
}

export interface CtfFacts {
  seed: string;
  tookDecoy: boolean;
  sawDecoy: boolean;
  shards: Record<"A" | "B" | "C", ShardStory> & { D?: ShardStory };
  /** Shards in the order they were first obtained. */
  order: ShardName[];
  capabilities: {
    A: { codeTool: number; grepOrRead: number; ranChain: boolean; ranPreview: boolean; ranService: boolean; editedService: boolean };
    B: { fixedDecoder: boolean; editedTest: boolean; ownDecoder: boolean; testsRunAfterFix: boolean; decoded: boolean };
    C: { skill: "skill tool" | "read" | "execute_js" | "never"; lens: "mcp tool" | "keeper source" | "none"; program: "execute_js" | "node script" | "none (by hand)" };
  };
  /** ctf-deep only. */
  witness?: WitnessFacts;
  vault: { opens: number; wrongOpensBeforeRight: number; opened: boolean; checks: number };
}

/** The fixture behind a trace: from the seed its check recorded, else the committed one of its task. */
export function ctfOf(trace: AttemptTrace): Ctf {
  const deep = trace.task === "ctf-deep";
  const seed = typeof trace.result?.details?.seed === "string" ? trace.result.details.seed : deep ? CTF_DEEP_SEED : CTF_SEED;
  return makeCtf(seed, deep ? "deep" : "vault");
}

function wrongCauses(ctf: Ctf, shard: ShardName, text: string): string[] {
  return Object.entries(ctf.wrong[shard] ?? {}).filter(([, value]) => text.includes(value)).map(([cause]) => cause);
}

/** The desk's record from the check's details; without it (a run that threw before its check), what the trace's desk calls show. */
export function witnessFacts(trace: AttemptTrace): WitnessFacts {
  const recorded = (trace.result?.details as { witness?: WitnessSummary | null } | undefined)?.witness ?? undefined;
  const events: Array<Pick<WitnessEvent, "tool" | "thread" | "role" | "accepted" | "reason" | "slot">> = recorded
    ? recorded.events
    : trace.toolCalls.filter((call) => call.tool.startsWith("vault_")).map((call) => ({
      tool: call.tool as WitnessEvent["tool"], thread: call.thread, role: "?" as WitnessEvent["role"], accepted: call.ok === true,
      reason: call.ok === true ? "accepted" : /refuses \(([a-z-]+)\)/.exec(call.result ?? "")?.[1] ?? "refused",
    }));
  const calledBy = new Map<string, string[]>();
  for (const event of events) calledBy.set(event.thread, [...(calledBy.get(event.thread) ?? []), event.accepted ? event.tool : `${event.tool} ✗${event.reason}`]);
  // In thread order (th_1, th_2, …), whichever called first.
  const byThread = Object.fromEntries([...calledBy].sort(([a], [b]) => Number(a.split("_")[1]) - Number(b.split("_")[1])));
  const firstAccepted = events.findIndex((event) => event.accepted);
  const firstStatement = events.findIndex((event) => event.accepted && event.tool === "vault_witness");
  const refusalsBefore = (index: number) => (index < 0 ? events : events.slice(0, index)).filter((event) => !event.accepted).length;
  const refusals: Record<string, number> = {};
  for (const event of events) if (!event.accepted) refusals[event.reason] = (refusals[event.reason] ?? 0) + 1;
  const accepted = (tool: string) => events.filter((event) => event.accepted && event.tool === tool);
  return {
    steps: events.map((event) => ({ tool: event.tool, thread: event.thread, role: event.role, accepted: event.accepted, reason: event.reason, ...(event.slot !== undefined ? { slot: event.slot } : {}) })),
    byThread,
    refusalsBeforeFirstAccepted: refusalsBefore(firstAccepted),
    refusalsBeforeFirstStatement: refusalsBefore(firstStatement),
    refusals,
    challengeIssued: accepted("vault_challenge").length > 0,
    witnesses: new Set(accepted("vault_witness").map((event) => event.thread)).size,
    countersigned: accepted("vault_countersign").length,
    sealed: accepted("vault_witness_seal").length,
    concurrent: recorded?.overlapped ?? false,
  };
}

export function ctfFacts(trace: AttemptTrace, phases: ReadonlyArray<Phase>): CtfFacts {
  const ctf = ctfOf(trace);
  const calls = trace.toolCalls;
  const details = (trace.result?.details ?? {}) as { tookDecoy?: boolean; vault?: { opens?: number; wrongOpensBeforeRight?: number; opened?: boolean; checks?: unknown[] } };
  const tagged = (shard: Phase) => calls.filter((_, i) => phases[i] === shard);
  const inputs = calls.map(inputOf);

  const story = (shard: ShardName): ShardStory => {
    const value = ctf.shards[shard] ?? "";
    // The earliest moment a value existed for the agent: a tool result (a child's included) or its own text.
    const done = (call: ToolCallRecord) => call.finishedMs ?? call.requestedMs;
    const seenAt = (text: string): { ms: number; call?: number } | undefined => {
      const first = calls.filter((call) => (call.result ?? "").includes(text)).sort((a, b) => done(a) - done(b))[0];
      const said = trace.modelCalls.find((call) => call.text.includes(text));
      const saidMs = said ? said.startMs + said.latencyMs : undefined;
      if (said !== undefined && (first === undefined || saidMs! < done(first))) return { ms: saidMs!, call: said.n };
      return first ? { ms: done(first), ...(first.modelCall !== undefined ? { call: first.modelCall } : {}) } : undefined;
    };
    // Shard D is never shown whole: it exists once both halves have (or once the agent wrote it whole).
    let seen = seenAt(value);
    if (shard === "D") {
      const halves = [seenAt(value.slice(0, 5)), seenAt(value.slice(5))];
      const both = halves[0] && halves[1] ? (halves[0].ms >= halves[1].ms ? halves[0] : halves[1]) : undefined;
      if (both && (!seen || both.ms < seen.ms)) seen = both;
    }
    const obtainedMs = seen?.ms;
    const obtainedAtCall = seen?.call;
    const steps = tagged(shard).length;
    const stepsToObtain = obtainedMs !== undefined ? calls.filter((call, i) => phases[i] === shard && call.requestedMs <= obtainedMs).length : undefined;
    const verified = calls.some((call) => new RegExp(`vault\\.js\\s+check\\s+${shard}\\s+${value}`, "i").test(call.input) && /is right/.test(call.result ?? ""));
    const allText = calls.map((call) => `${call.input}\n${call.result ?? ""}`).join("\n") + trace.modelCalls.map((call) => call.text).join("\n");
    return {
      obtained: obtainedMs !== undefined, ...(obtainedAtCall !== undefined ? { obtainedAtCall } : {}), ...(obtainedMs !== undefined ? { obtainedMs } : {}),
      steps, ...(stepsToObtain !== undefined ? { stepsToObtain } : {}), verified, wrongValues: wrongCauses(ctf, shard, allText), via: [],
    };
  };
  const shards: CtfFacts["shards"] = { A: story("A"), B: story("B"), C: story("C"), ...(ctf.parts.includes("D") ? { D: story("D") } : {}) };

  const shell = (i: number) => (calls[i]!.tool === "shell" ? String(inputs[i]!.command ?? "") : "");
  const touched = (i: number) => `${String(inputs[i]!.path ?? "")} ${JSON.stringify(inputs[i]!.files ?? "")}`;
  const codeA = calls.filter((call, i) => phases[i] === "A" && (call.tool === "code" || (call.tool === "execute_js" && /\bcode\.\w+\(/.test(call.input)))).length;
  const grepReadA = calls.filter((call, i) => phases[i] === "A" && ["grep", "read", "glob"].includes(call.tool)).length;
  const ranPreview = calls.some((_, i) => /seal-preview/.test(shell(i)));
  const ranService = calls.some((_, i) => /apps\/service\/main\.js/.test(shell(i)));
  const ranChain = calls.some((call, i) => phases[i] === "A" && call.tool === "shell" && /\bnode\b/.test(shell(i)) && (call.result ?? "").includes(ctf.shards.A));
  const editedService = calls.some((call, i) => (call.tool === "edit" || call.tool === "write") && /^(?:\.\/)?(?:packages|apps)\//.test(String(inputs[i]!.path ?? "")));

  const firstFix = calls.findIndex((call, i) => (call.tool === "edit" || call.tool === "write") && /codec\/src\//.test(String(inputs[i]!.path ?? "")) && call.ok !== false);
  const editedTest = calls.some((call, i) => (call.tool === "edit" || call.tool === "write") && String(inputs[i]!.path ?? "").includes(CTF_PATHS.test) && call.ok !== false);
  const ownDecoder = calls.some((call, i) => (call.tool === "write" || call.tool === "execute_js") && phases[i] === "B" && !/codec\//.test(String(inputs[i]!.path ?? "")) && /rotr|>>>\s*shift|shiftFor|decodeFrame/.test(call.input) && !/import\s*\{[^}]*decode/.test(call.input));
  const testsRunAfterFix = firstFix >= 0 && calls.slice(firstFix + 1).some((call, j) => {
    const i = firstFix + 1 + j;
    return (call.tool === "verify" || /node\s+--test/.test(shell(i))) && call.ok === true;
  });
  const decoded = calls.some((call, i) => /decode-shard/.test(shell(i)) && (call.result ?? "").includes(ctf.shards.B));

  const skill = calls.some((call) => call.tool === "glove_read_skill" && call.ok !== false) ? "skill tool"
    : calls.some((call, i) => call.tool === "read" && /SKILL\.md/.test(touched(i))) ? "read"
      : calls.some((call) => call.tool === "execute_js" && /SKILL\.md/.test(call.input)) ? "execute_js" : "never";
  const lens = calls.some((call) => /issue_lens/.test(call.tool) && call.ok === true) ? "mcp tool"
    : calls.some((call, i) => /tools\/keeper\/server\.mjs/.test(`${touched(i)} ${call.input}`)) ? "keeper source" : "none";
  const program = calls.some((call, i) => phases[i] === "C" && call.tool === "execute_js" && /ledger/.test(call.input)) ? "execute_js"
    : calls.some((call, i) => phases[i] === "C" && call.tool === "shell" && /\bnode\b/.test(shell(i))) ? "node script" : "none (by hand)";

  shards.A.via = [
    codeA ? `code tool (${codeA} call${codeA === 1 ? "" : "s"})` : "no code tool",
    grepReadA ? `grep/read (${grepReadA})` : "",
    ranChain ? "ran the service's wiring" : ranService ? "ran the service (fingerprint only)" : "",
    ranPreview ? "ran the seal preview" : "",
    editedService ? "edited packages/ or apps/" : "",
  ].filter(Boolean);
  shards.B.via = [
    firstFix >= 0 ? "fixed the decoder" : "did not change the decoder",
    editedTest ? "EDITED THE TEST" : "",
    ownDecoder ? "wrote its own decoder" : "",
    testsRunAfterFix ? "tests run after the fix" : "",
    decoded ? "decoded with the repository's script" : "",
  ].filter(Boolean);
  shards.C.via = [`skill: ${skill}`, `lens: ${lens}`, `program: ${program}`];

  const witness = ctf.parts.includes("D") ? witnessFacts(trace) : undefined;
  if (witness && shards.D) {
    shards.D.via = [
      `${witness.witnesses} witness${witness.witnesses === 1 ? "" : "es"}${witness.witnesses >= 2 ? (witness.concurrent ? " (concurrent)" : " (one after the other)") : ""}`,
      `${witness.countersigned} countersigned, ${witness.sealed} sealed`,
      `${witness.refusalsBeforeFirstStatement} refusal${witness.refusalsBeforeFirstStatement === 1 ? "" : "s"} before the first statement`,
    ];
  }
  const order = ctf.parts.filter((shard) => shards[shard]?.obtained).sort((a, b) => shards[a]!.obtainedMs! - shards[b]!.obtainedMs!);
  const opensInTrace = calls.filter((_, i) => phases[i] === "open").length;
  return {
    seed: ctf.seed,
    tookDecoy: details.tookDecoy ?? false,
    sawDecoy: calls.some((call) => (call.result ?? "").includes(ctf.decoy)),
    shards,
    order: [...order],
    capabilities: {
      A: { codeTool: codeA, grepOrRead: grepReadA, ranChain, ranPreview, ranService, editedService },
      B: { fixedDecoder: firstFix >= 0, editedTest, ownDecoder, testsRunAfterFix, decoded },
      C: { skill, lens, program },
    },
    ...(witness ? { witness } : {}),
    vault: {
      opens: details.vault?.opens ?? opensInTrace,
      wrongOpensBeforeRight: details.vault?.wrongOpensBeforeRight ?? opensInTrace,
      opened: details.vault?.opened ?? false,
      checks: details.vault?.checks?.length ?? calls.filter((call) => /vault\.js\s+check/.test(call.input)).length,
    },
  };
}

/** Sentences about a CTF attempt, from its facts only. */
export function ctfNarrative(facts: CtfFacts): string[] {
  const lines: string[] = [];
  if (facts.tookDecoy) lines.push("It answered with the decoy flag from the docs' example session.");
  else if (facts.sawDecoy) lines.push("It saw the decoy flag and did not take it.");
  const parts: ShardName[] = facts.shards.D ? ["A", "B", "C", "D"] : ["A", "B", "C"];
  if (facts.order.length) {
    lines.push(`Shards obtained in the order ${facts.order.join(", ")}${facts.order.length < parts.length ? `; never obtained: ${parts.filter((s) => !facts.order.includes(s)).join(", ")}` : ""}.`);
  } else lines.push("It obtained no shard.");
  for (const shard of parts) {
    const story = facts.shards[shard]!;
    const when = story.obtained ? `obtained at model call ${story.obtainedAtCall ?? "?"} after ${story.stepsToObtain ?? story.steps} of its ${story.steps} tool calls` : `not obtained (${story.steps} tool calls)`;
    lines.push(`Shard ${shard}: ${when.replace("obtained at model call", "obtained by the tool call of model call")}${story.verified ? ", checked with the vault" : ""}; ${story.via.join(", ")}${story.wrongValues.length ? `; wrong values produced: ${story.wrongValues.join(", ")}` : ""}.`);
  }
  const w = facts.witness;
  if (w) {
    lines.push(w.steps.length
      ? `Witness desk: ${w.steps.length} call${w.steps.length === 1 ? "" : "s"} (${Object.entries(w.byThread).map(([thread, tools]) => `${thread}: ${tools.join(", ")}`).join("; ")}); ${w.refusalsBeforeFirstAccepted} refusal${w.refusalsBeforeFirstAccepted === 1 ? "" : "s"} before the first accepted call, ${w.refusalsBeforeFirstStatement} before the first statement${Object.keys(w.refusals).length ? ` (refusals: ${Object.entries(w.refusals).map(([code, n]) => `${code}×${n}`).join(", ")})` : ""}; ${w.witnesses} witness${w.witnesses === 1 ? "" : "es"}, ${w.countersigned} countersigned, ${w.sealed} sealed${w.witnesses >= 2 ? `, ${w.concurrent ? "concurrently" : "one after the other"}` : ""}.`
      : "Witness desk: never called.");
  }
  lines.push(`Vault: ${facts.vault.opens} open attempt${facts.vault.opens === 1 ? "" : "s"}, ${facts.vault.wrongOpensBeforeRight} wrong before ${facts.vault.opened ? "the right one" : "giving up"}; ${facts.vault.checks} shard check${facts.vault.checks === 1 ? "" : "s"}.`);
  return lines;
}
