/**
 * `lether -p`: one run with nobody present. Approvals never wait: a call the
 * policy would ask about is denied unless `--approve-kinds` covers it, and a
 * question gets no answer. The surface is closed on every path.
 */
import { allowKinds, encodeEvent, firstOf, type InteractionPolicy, type LetherEvent, type PendingApproval, type RunResult, type Surface, type TrustStatus } from "lether";
import { UsageError, str, type Values } from "./args.js";
import { isTerminal, message, projectRoot, readAll, write, type MainIo } from "./io.js";
import { chooseModel, closeSurface, flagSettings, openRunSurface, parseKinds, parseMaxOutputTokens, parseMaxTurns, parseVision, sessionChoice, trustNote } from "./session.js";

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
  /** Set when the turn ended because the model's reply was cut off at its output limit: why it counts as cut off. */
  cutOff?: string;
  error?: string;
  interrupted: boolean;
  sessionId?: string;
  model: string;
  usage: Record<string, { tokensIn: number; tokensOut: number; cacheRead: number; cacheCreation: number }>;
  durationMs: number;
  calls: { total: number; denied: number; failed: number; byTool: Record<string, { count: number; denied: number; failed: number }> };
  exitCode: number;
}

/**
 * What the model (and the json output) is told about a call nobody could
 * approve: that nobody is present, and which flag would let it run next time.
 */
export function headlessNote(request: PendingApproval): string {
  const ways: string[] = [];
  const rule = request.alwaysAllow[0];
  // A rule as long as a whole command would crowd out the rest; the json output still carries it.
  if (rule && rule.length <= 200) ways.push(`--allow "${rule}"`);
  if (request.callKind === "edit") ways.push("--mode accept-edits");
  ways.push(`--approve-kinds ${request.callKind}`);
  const last = ways.pop()!;
  const options = ways.length ? `${ways.join(", ")} or ${last}` : last;
  return `nobody is present to approve calls in this headless run (lether -p), so it was not run. Whoever starts the run can allow it with ${options}.`;
}

/** Deny approvals with a reason that names a way to allow them; leave questions unanswered. */
export function headlessPolicy(kinds: ReturnType<typeof parseKinds>): InteractionPolicy {
  const deny: InteractionPolicy = (request) => {
    if (request.kind === "question") return { answer: undefined };
    return { decision: "deny", note: headlessNote(request) };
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
  parseMaxTurns(str(values["max-turns"]));
  parseMaxOutputTokens(str(values["max-output-tokens"]));
  parseVision(values);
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

  // A reader that goes away (`lether -p ... | head`) stops the run like an interrupt, so the
  // session is still saved and closed; nothing more is written to the closed stream.
  const out = guardOutput(io.stdout);
  const stop = new AbortController();
  const onClosed = () => { if (!stop.signal.aborted) stop.abort(new Error("Standard output was closed.")); };
  out.closed.then(onClosed, onClosed);
  const signal = io.signal ? AbortSignal.any([io.signal, stop.signal]) : stop.signal;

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
    for await (const event of surface.events.stream({ replay: true, buffer: 100_000 })) {
      if (out.isClosed()) continue;
      await out.write(encodeEvent(event));
    }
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
    if (!usageError && !signal.aborted) result = await surface.lether.run(text, signal);
  } catch (cause) {
    error = message(cause);
  } finally {
    try {
      summary = { usage: usageOf(surface), calls: summarizeCalls(surface), ...(surface.assembled.sessionId ? { sessionId: surface.assembled.sessionId } : {}) };
    } finally {
      stopWatching();
      stopProgress();
      await closeSurface(surface, signal.aborted ? "The run was interrupted." : "The run finished.");
      await pump;
      out.release();
    }
  }

  if (usageError) {
    write(io.stderr, `lether: ${usageError}`);
    return 2;
  }
  const interrupted = Boolean(io.signal?.aborted);
  // 141 is what a shell reports for a writer stopped by SIGPIPE.
  const exitCode = out.isClosed() ? 141 : interrupted ? 130 : error !== undefined || !result?.complete ? 1 : 0;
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
    ...(result?.cutOff ? { cutOff: result.cutOff } : {}),
    ...(error !== undefined ? { error } : {}),
    interrupted: interrupted || out.isClosed(),
    ...(summary?.sessionId ? { sessionId: summary.sessionId } : {}),
    model: chosen.setup.label,
    usage: summary?.usage ?? {},
    durationMs: Date.now() - started,
    calls: summary?.calls ?? { total: 0, denied: 0, failed: 0, byTool: {} },
    exitCode,
  };

  // On stderr in every format: the json carries it too, but a person reading a script's log should see it.
  if (output.cutOff) write(io.stderr, `lether: ${cutOffNote(output.cutOff, chosen.setup.outputLimit)}`);
  if (out.isClosed()) {
    write(io.stderr, "lether: standard output was closed; the run was stopped and the session saved.");
    return exitCode;
  }
  if (format === "text") {
    if (output.result) await out.write(output.result.endsWith("\n") ? output.result : `${output.result}\n`);
    if (output.report) await out.write(`\n${output.report}${output.report.endsWith("\n") ? "" : "\n"}`);
    if (error !== undefined) write(io.stderr, `lether: the turn failed: ${error}`);
    if (output.questions.length) write(io.stderr, `lether: the turn ended on ${output.questions.length === 1 ? "a question" : "questions"} nobody could answer: ${output.questions.join(" | ")}`);
    if (interrupted) write(io.stderr, "lether: interrupted.");
    else if (!output.complete && error === undefined) write(io.stderr, `lether: the completion gate was not satisfied${output.problems.length ? `: ${output.problems.join(" ")}` : "."}`);
    if (output.sessionId && !values.quiet) write(io.stderr, `lether: session ${output.sessionId} (continue it with --resume ${output.sessionId})`);
  } else {
    await out.write(`${JSON.stringify(output)}\n`);
  }
  return exitCode;
}

/** One line for a turn that ended because the model's reply was cut off at its output limit. */
export function cutOffNote(cutOff: string, limit: number | undefined): string {
  return `the model's reply was cut off at its output limit (${cutOff}), so the turn ended unfinished. ${limit !== undefined ? `The limit is ${limit} output tokens; raise it with --max-output-tokens.` : "Raise the limit with --max-output-tokens."}`;
}

/**
 * Writes that wait for a slow reader (back-pressure) and stop once the
 * stream fails or closes (EPIPE: the reader went away), instead of
 * throwing an unhandled 'error' or waiting for a drain that never comes.
 */
export function guardOutput(stream: NodeJS.WritableStream): { write(text: string): Promise<void>; isClosed(): boolean; closed: Promise<void>; release(): void } {
  let closed = false;
  let markClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => { markClosed = resolve; });
  const close = (): void => {
    if (closed) return;
    closed = true;
    markClosed();
  };
  const onError = (): void => close();
  stream.on("error", onError);
  stream.on("close", close);
  return {
    closed: closedPromise,
    isClosed: () => closed,
    async write(text) {
      if (closed) return;
      let flushed: boolean;
      try {
        flushed = stream.write(text);
      } catch {
        return close();
      }
      if (flushed || closed) return;
      await Promise.race([new Promise<void>((resolve) => stream.once("drain", () => resolve())), closedPromise]);
    },
    release() {
      // The error listener stays: a late EPIPE after the last write must not crash the process either.
      stream.off("close", close);
    },
  };
}
