/**
 * `lether -p`: one run with nobody present. Approvals never wait: a call the
 * policy would ask about is denied unless `--approve-kinds` covers it, and a
 * question gets no answer. The surface is closed on every path.
 */
import { allowKinds, encodeEvent, firstOf, type InteractionPolicy, type LetherEvent, type RunResult, type Surface, type TrustStatus } from "lether";
import { UsageError, str, type Values } from "./args.js";
import { isTerminal, message, projectRoot, readAll, write, type MainIo } from "./io.js";
import { chooseModel, flagSettings, openRunSurface, parseKinds, sessionChoice, trustNote } from "./session.js";

export type OutputFormat = "text" | "json" | "stream-json";
const FORMATS: ReadonlyArray<OutputFormat> = ["text", "json", "stream-json"];

/** What `--output-format json` prints, and the last line of `stream-json`. */
export interface HeadlessResult {
  type: "result";
  /** The final reply. */
  result: string;
  complete: boolean;
  rounds: number;
  problems: string[];
  /** The host-written verification report. */
  report: string;
  /** Questions the turn ended on; nobody answered them. */
  questions: string[];
  /** Calls denied because nobody was present to approve them. */
  denied: Array<{ tool: string; description: string; reason: string; allowWith?: string }>;
  /** Inline commands of a slash command that were not run. */
  notRun: string[];
  stopped?: string;
  error?: string;
  interrupted: boolean;
  sessionId?: string;
  model: string;
  usage: Record<string, { tokensIn: number; tokensOut: number; cacheRead: number; cacheCreation: number }>;
  durationMs: number;
  calls: { total: number; denied: number; failed: number; byTool: Record<string, { count: number; denied: number; failed: number }> };
  exitCode: number;
}

const DENY_NOTE = "This is a headless run: nobody is present to approve the call, so it was denied.";

/** Deny approvals with a reason that names a way to allow them; leave questions unanswered. */
export function headlessPolicy(kinds: ReturnType<typeof parseKinds>): InteractionPolicy {
  const deny: InteractionPolicy = (request) => {
    if (request.kind === "question") return { answer: undefined };
    const rule = request.alwaysAllow[0];
    return { decision: "deny", note: `${DENY_NOTE}${rule ? ` Re-run with --allow "${rule}" to allow it.` : ""}` };
  };
  return kinds.length ? firstOf(allowKinds(kinds), deny) : deny;
}

function summarizeCalls(surface: Surface): HeadlessResult["calls"] {
  const byTool: HeadlessResult["calls"]["byTool"] = {};
  let denied = 0;
  let failed = 0;
  const records = surface.lether.calls();
  for (const record of records) {
    const entry = byTool[record.tool] ??= { count: 0, denied: 0, failed: 0 };
    entry.count++;
    if (record.decision === "deny") { entry.denied++; denied++; } else if (!record.ok) { entry.failed++; failed++; }
  }
  return { total: records.length, denied, failed, byTool };
}

function usageOf(surface: Surface): HeadlessResult["usage"] {
  const out: HeadlessResult["usage"] = {};
  for (const [thread, usage] of Object.entries(surface.lether.usage())) {
    out[thread] = { tokensIn: usage.tokens_in, tokensOut: usage.tokens_out, cacheRead: usage.cache_read_input_tokens, cacheCreation: usage.cache_creation_input_tokens };
  }
  return out;
}

/** Progress for a person watching stderr in text mode. */
function progress(io: MainIo, surface: Surface): () => void {
  const asked = new Map<string, string>();
  return surface.events.on((event: LetherEvent) => {
    switch (event.type) {
      case "tool.finished":
        write(io.stderr, `  ${event.ok ? "" : "failed: "}${event.tool}: ${event.summary}`);
        break;
      case "approval.requested":
        asked.set(event.id, event.description);
        break;
      case "approval.resolved":
        if (event.decision === "deny") write(io.stderr, `  denied: ${asked.get(event.id) ?? "a call"}${event.note ? ` (${event.note})` : ""}`);
        else write(io.stderr, `  approved: ${asked.get(event.id) ?? "a call"}`);
        break;
      case "question.asked":
        write(io.stderr, `  question left unanswered (headless): ${event.question.split("\n")[0]}`);
        break;
      case "gate.round":
        write(io.stderr, `  the completion gate sent the turn back: ${event.message.split("\n")[0]}`);
        break;
      case "thread.spawned":
        write(io.stderr, `  started thread ${event.thread} (${event.kind}): ${event.goal.split("\n")[0]}`);
        break;
      case "turn.failed":
        write(io.stderr, `  turn ${event.aborted ? "stopped" : "failed"} on ${event.thread}: ${event.error}`);
        break;
      default:
        break;
    }
  });
}

export async function runHeadless(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  const format = (str(values["output-format"]) ?? "text") as OutputFormat;
  if (!FORMATS.includes(format)) throw new UsageError(`--output-format ${format}: use one of ${FORMATS.join(", ")}.`);
  const kinds = parseKinds(str(values["approve-kinds"]));
  const flags = flagSettings(values);
  const session = sessionChoice(values);
  if (values["no-persist"] && session !== "new") throw new UsageError("--no-persist cannot continue or resume a session.");
  const root = projectRoot(io, str(values.cwd));

  let prompt = positionals.join(" ").trim();
  if (!prompt && !isTerminal(io)) prompt = (await readAll(io.stdin, io.signal)).trim();
  if (!prompt) throw new UsageError("-p needs a prompt: lether -p \"<prompt>\", or pipe one to standard input.");

  const chosen = chooseModel(io, root, values, flags);
  if (!chosen.ok) {
    write(io.stderr, `lether: ${chosen.error}`);
    return 2;
  }
  if (chosen.setup.note) write(io.stderr, `lether: ${chosen.setup.note}`);
  if (io.signal?.aborted) return 130;

  const started = Date.now();
  let untrusted: TrustStatus | undefined;
  let surface: Surface;
  try {
    surface = await openRunSurface(io, {
      root, model: chosen.setup, values, flags, policy: headlessPolicy(kinds), session,
      onTrust: async (status) => { untrusted = status; return false; },
    });
  } catch (cause) {
    const text = message(cause);
    write(io.stderr, `lether: ${text}`);
    return /There is no session/.test(text) ? 2 : 1;
  }
  if (untrusted) write(io.stderr, trustNote(untrusted));

  const denied: HeadlessResult["denied"] = [];
  const asked = new Map<string, { tool: string; description: string; allowWith?: string }>();
  const stopWatching = surface.events.on((event) => {
    if (event.type === "approval.requested") asked.set(event.id, { tool: event.tool, description: event.description, ...(event.alwaysAllow[0] ? { allowWith: event.alwaysAllow[0] } : {}) });
    if (event.type === "approval.resolved" && event.decision === "deny") {
      const request = asked.get(event.id);
      denied.push({ tool: request?.tool ?? "unknown", description: request?.description ?? "", reason: event.note ?? "denied", ...(request?.allowWith ? { allowWith: request.allowWith } : {}) });
    }
  });
  const stopProgress = format === "text" && !values.quiet ? progress(io, surface) : () => undefined;
  // Replay: the session.started event was published while the surface was opened.
  const pump = format === "stream-json" ? (async () => {
    for await (const event of surface.events.stream({ replay: true, buffer: 100_000 })) io.stdout.write(encodeEvent(event));
  })() : undefined;

  let result: RunResult | undefined;
  let error: string | undefined;
  let usageError: string | undefined;
  let notRun: string[] = [];
  let summary: Pick<HeadlessResult, "usage" | "calls" | "sessionId"> | undefined;
  try {
    let text = prompt;
    if (/^\s*\//.test(prompt)) {
      const expansion = await surface.assembled.expand(prompt);
      if (!expansion) {
        const known = surface.assembled.commands().map((command) => `/${command.name}`);
        usageError = `${prompt.trim().split(/\s/)[0]} is not a command here. Known: ${known.join(", ") || "none"}.`;
      } else if (expansion.error) {
        usageError = expansion.error;
      } else {
        text = expansion.prompt;
        notRun = expansion.notRun;
        if (notRun.length) write(io.stderr, `lether: the command's shell lines were not run: ${notRun.join("; ")}`);
      }
    }
    if (!usageError && !io.signal?.aborted) result = await surface.lether.run(text, io.signal);
  } catch (cause) {
    error = message(cause);
  } finally {
    try {
      summary = { usage: usageOf(surface), calls: summarizeCalls(surface), ...(surface.assembled.sessionId ? { sessionId: surface.assembled.sessionId } : {}) };
    } finally {
      stopWatching();
      stopProgress();
      await surface.close(io.signal?.aborted ? "The run was interrupted." : "The run finished.");
      await pump;
    }
  }

  if (usageError) {
    write(io.stderr, `lether: ${usageError}`);
    return 2;
  }
  const interrupted = Boolean(io.signal?.aborted);
  const exitCode = interrupted ? 130 : error !== undefined || !result?.complete ? 1 : 0;
  const output: HeadlessResult = {
    type: "result",
    result: result?.text ?? "",
    complete: result?.complete ?? false,
    rounds: result?.rounds ?? 0,
    problems: result?.problems ?? [],
    report: result?.report ?? "",
    questions: result?.questions ?? [],
    denied,
    notRun,
    ...(result?.stopped ? { stopped: result.stopped } : {}),
    ...(error !== undefined ? { error } : {}),
    interrupted,
    ...(summary?.sessionId ? { sessionId: summary.sessionId } : {}),
    model: chosen.setup.label,
    usage: summary?.usage ?? {},
    durationMs: Date.now() - started,
    calls: summary?.calls ?? { total: 0, denied: 0, failed: 0, byTool: {} },
    exitCode,
  };

  if (format === "text") {
    if (output.result) write(io.stdout, output.result);
    if (output.report) write(io.stdout, `\n${output.report}`);
    if (error !== undefined) write(io.stderr, `lether: the turn failed: ${error}`);
    if (output.questions.length) write(io.stderr, `lether: the turn ended on ${output.questions.length === 1 ? "a question" : "questions"} nobody could answer: ${output.questions.join(" | ")}`);
    if (interrupted) write(io.stderr, "lether: interrupted.");
    else if (!output.complete && error === undefined) write(io.stderr, `lether: the completion gate was not satisfied${output.problems.length ? `: ${output.problems.join(" ")}` : "."}`);
    if (output.sessionId && !values.quiet) write(io.stderr, `lether: session ${output.sessionId} (continue it with --resume ${output.sessionId})`);
  } else {
    io.stdout.write(`${JSON.stringify(output)}\n`);
  }
  return exitCode;
}
