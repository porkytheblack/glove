/**
 * The lether command as a function: arguments and streams in, an exit code
 * out. It never exits the process and never reads the process's environment
 * or directory; `main.ts` wires those in.
 */
import { SUBCOMMANDS, UsageError, parseCommandLine, str, type Subcommand } from "./cli/args.js";
import { parseMaxOutputTokens, parseMaxTurns, parseVision } from "./cli/session.js";
import { doctorCommand } from "./cli/commands/doctor.js";
import { mcpCommand } from "./cli/commands/mcp.js";
import { pluginCommand } from "./cli/commands/plugin.js";
import { ciSilencesTerminal, homeOf, isTerminal } from "./cli/io.js";
import { rewindCommand } from "./cli/commands/rewind.js";
import { sessionsCommand } from "./cli/commands/sessions.js";
import { trustCommand } from "./cli/commands/trust.js";
import { runHeadless } from "./cli/headless.js";
import { MAIN_HELP, commandHelp } from "./cli/help.js";
import { runInteractive } from "./cli/interactive.js";
import { message, write, type MainIo } from "./cli/io.js";
import { versionText } from "./cli/version.js";

export type { MainIo } from "./cli/io.js";
export type { HeadlessResult, OutputFormat } from "./cli/headless.js";

function usage(io: MainIo, error: UsageError): number {
  write(io.stderr, `lether: ${error.message}\n`);
  write(io.stderr, error.topic && error.topic !== "help" ? commandHelp(error.topic) : MAIN_HELP);
  return 2;
}

/** Run the lether command and return its exit code. */
export async function main(argv: ReadonlyArray<string>, io: MainIo): Promise<number> {
  try {
    const { subcommand, values, positionals } = parseCommandLine(argv);
    if (values.version) {
      io.stdout.write(versionText());
      return 0;
    }
    if (subcommand === "help" || (values.help && !subcommand)) {
      const topic = subcommand === "help" ? positionals[0] : undefined;
      if (topic === undefined) {
        write(io.stdout, MAIN_HELP);
        return 0;
      }
      if (!(SUBCOMMANDS as ReadonlyArray<string>).includes(topic)) throw new UsageError(`There is no command ${topic}. Commands: ${SUBCOMMANDS.join(", ")}.`);
      write(io.stdout, commandHelp(topic as Subcommand));
      return 0;
    }
    if (values.help && subcommand) {
      write(io.stdout, commandHelp(subcommand));
      return 0;
    }
    switch (subcommand) {
      case "sessions": return await sessionsCommand(io, values, positionals);
      case "trust": return await trustCommand(io, values, positionals);
      case "doctor": return await doctorCommand(io, values, positionals);
      case "plugin": return await pluginCommand(io, values, positionals);
      case "mcp": return await mcpCommand(io, values, positionals);
      case "rewind": return await rewindCommand(io, values, positionals);
      case "acp": {
        // Loaded only when used: the protocol SDK is not needed by any other command.
        const maxTurns = parseMaxTurns(str(values["max-turns"]));
        const maxOutputTokens = parseMaxOutputTokens(str(values["max-output-tokens"]));
        const vision = parseVision(values);
        const { runAcp } = await import("lether-acp");
        return await runAcp({
          stdin: io.stdin, stdout: io.stdout, stderr: io.stderr, env: io.env, cwd: io.cwd, home: homeOf(io),
          ...(maxTurns !== undefined ? { maxTurns } : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(vision !== undefined ? { vision } : {}),
          ...(io.model ? { model: io.model } : {}), ...(io.resolveModel ? { resolveModel: io.resolveModel } : {}),
        });
      }
      case undefined: break;
    }
    if (values.json) throw new UsageError("--json is for subcommands; use --output-format json with -p.");
    if (values.print) return await runHeadless(io, values, positionals);
    const silencing = io.runTui ? undefined : ciSilencesTerminal(io.env);
    if (silencing && isTerminal(io)) {
      // Ink would draw nothing until exit, leaving a person typing into a blank screen.
      write(io.stderr, `lether: ${silencing} is set, so the terminal interface would draw nothing until it exits. Run it with ${silencing} unset (for example: env -u ${silencing} lether), or use -p "<prompt>" for a headless run.`);
      return 2;
    }
    // The interface (ink, react) is loaded only when used, so headless runs and subcommands start faster.
    return await runInteractive(io, values, positionals, io.runTui ?? (await import("./tui/index.js")).runTui);
  } catch (error) {
    if (error instanceof UsageError) return usage(io, error);
    write(io.stderr, `lether: ${message(error)}`);
    return 1;
  }
}
