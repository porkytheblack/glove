/**
 * No `-p`: the terminal interface. The surface is opened here, with the
 * stored trust decision (the interface contract has no way to ask the user
 * about trust before the surface exists), handed to `runTui`, and closed here.
 */
import type { TrustStatus } from "lether";
import type { RunTui } from "../contract.js";
import { UsageError, str, type Values } from "./args.js";
import { isTerminal, message, projectRoot, write, type MainIo } from "./io.js";
import { chooseModel, closeSurface, flagSettings, openRunSurface, parseMaxOutputTokens, parseMaxTurns, parseVision, sessionChoice, trustNote } from "./session.js";

export async function runInteractive(io: MainIo, values: Values, positionals: string[], runTui: RunTui): Promise<number> {
  if (!isTerminal(io)) throw new UsageError("Standard input is not a terminal. Use lether -p \"<prompt>\" for a run without the terminal interface.");
  if (values["output-format"] !== undefined || values["approve-kinds"] !== undefined) throw new UsageError("--output-format and --approve-kinds apply to headless runs (-p).");
  parseMaxTurns(str(values["max-turns"]));
  parseMaxOutputTokens(str(values["max-output-tokens"]));
  parseVision(values);
  const flags = flagSettings(values);
  const session = sessionChoice(values);
  if (values["no-persist"] && session !== "new") throw new UsageError("--no-persist cannot continue or resume a session.");
  const root = projectRoot(io, str(values.cwd));
  const chosen = chooseModel(io, root, values, flags);
  if (!chosen.ok) {
    write(io.stderr, `lether: ${chosen.error}`);
    return 2;
  }
  if (chosen.setup.note) write(io.stderr, `lether: ${chosen.setup.note}`);
  let untrusted: TrustStatus | undefined;
  let surface;
  try {
    surface = await openRunSurface(io, {
      root, model: chosen.setup, values, flags, session,
      onTrust: async (status) => { untrusted = status; return false; },
    });
  } catch (cause) {
    const text = message(cause);
    write(io.stderr, `lether: ${text}`);
    return /There is no session/.test(text) ? 2 : 1;
  }
  if (untrusted) write(io.stderr, trustNote(untrusted));
  const initialPrompt = positionals.join(" ").trim();
  try {
    // A signal (SIGTERM, or SIGINT sent from outside: in raw mode Ctrl+C is a key) makes the interface quit.
    const code = await runTui({
      surface,
      stdin: io.stdin,
      stdout: io.stdout,
      modelLabel: chosen.setup.label,
      ...(initialPrompt ? { initialPrompt } : {}),
      ...(io.signal ? { signal: io.signal } : {}),
    });
    return io.signal?.aborted ? 130 : code;
  } finally {
    await closeSurface(surface, io.signal?.aborted ? "The terminal interface was interrupted." : "The terminal interface closed.");
  }
}
