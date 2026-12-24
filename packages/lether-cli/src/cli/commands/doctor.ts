/**
 * `lether doctor`: the session a run would build (assembled without a prompt
 * to the model, not saved, trust as stored), with the model configuration
 * and versions. Exits 1 when anything was not loaded or not usable.
 */
import { str, type Values } from "../args.js";
import { message, projectRoot, write, type MainIo } from "../io.js";
import { unusableModel } from "../model.js";
import { chooseModel, flagSettings, openRunSurface } from "../session.js";
import { versions } from "../version.js";

export async function doctorCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  if (positionals.length) {
    write(io.stderr, `lether: doctor takes no arguments (got ${positionals.join(" ")}).`);
    return 2;
  }
  const root = projectRoot(io, str(values.cwd));
  const flags = flagSettings(values);
  const chosen = chooseModel(io, root, values, flags);
  const problems: string[] = [];
  const modelLines = chosen.ok
    ? [`lead      ${chosen.setup.label} (from ${chosen.setup.from})`, ...(chosen.setup.note ? [chosen.setup.note] : [])]
    : ["lead      not configured", ...chosen.error.split("\n")];
  if (!chosen.ok) problems.push("No model is configured: a run would exit 2.");

  let report: string;
  let surfaceProblems: string[] = [];
  try {
    const surface = await openRunSurface(io, {
      root, values, flags, persist: false,
      model: chosen.ok ? chosen.setup : { model: unusableModel("doctor does not prompt a model"), label: "none", from: "injected" },
    });
    try {
      report = await surface.assembled.doctor();
      surfaceProblems = [...new Set(surface.assembled.problems)];
    } finally {
      await surface.close("doctor finished");
    }
  } catch (cause) {
    report = `The session could not be assembled: ${message(cause)}`;
    problems.push(report);
  }
  problems.push(...surfaceProblems);

  const all = versions();
  const indent = (lines: string[]) => lines.map((line) => `  ${line}`).join("\n");
  write(io.stdout, [
    report,
    "",
    "Model configuration",
    indent([
      ...modelLines,
      `provider  ${io.env.LETHER_PROVIDER ? `LETHER_PROVIDER=${io.env.LETHER_PROVIDER}` : "LETHER_PROVIDER unset"}`,
      `model     ${io.env.LETHER_MODEL ? `LETHER_MODEL=${io.env.LETHER_MODEL}` : "LETHER_MODEL unset"}`,
    ]),
    "",
    "Versions",
    indent(Object.entries(all).map(([name, version]) => `${name.padEnd(10)} ${version}`)),
    "",
    problems.length ? `${problems.length} problem${problems.length === 1 ? "" : "s"} found:\n${indent(problems)}` : "No problems found.",
  ].join("\n"));
  return problems.length ? 1 : 0;
}
