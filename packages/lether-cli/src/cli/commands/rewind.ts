/**
 * `lether rewind`: a saved session's checkpoints, and putting the files back
 * at one of them. The session is opened (and locked) as a run would open it,
 * but the model is never prompted; the conversation is left as it is.
 */
import { listSessions } from "lether";
import { UsageError, str, type Values } from "../args.js";
import { realRoot } from "../context.js";
import { homeOf, message, projectRoot, write, type MainIo } from "../io.js";
import { unusableModel } from "../model.js";
import { openRunSurface } from "../session.js";

export async function rewindCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  if (positionals.length) throw new UsageError(`Unexpected ${positionals.join(" ")}.`, "rewind");
  const to = str(values.to);
  if (to !== undefined && values.list) throw new UsageError("Give --list or --to <checkpoint>, not both.", "rewind");
  const root = realRoot(projectRoot(io, str(values.cwd)));
  const home = homeOf(io);
  const wanted = str(values.session);
  if (!wanted && !listSessions({ root, home, limit: 1 }).length) {
    write(io.stderr, `lether: there are no saved sessions for ${root}, so there is nothing to rewind.`);
    return 1;
  }
  let surface;
  try {
    surface = await openRunSurface(io, {
      root, values: { "no-semantic": true, "no-watch": true }, flags: undefined, session: wanted ?? "latest",
      model: { model: unusableModel("rewind does not prompt a model"), label: "none", from: "injected" },
    });
  } catch (cause) {
    write(io.stderr, `lether: ${message(cause)}`);
    return 1;
  }
  try {
    const checkpoints = surface.lether.checkpoints();
    const sessionId = surface.assembled.sessionId;
    if (to === undefined) {
      if (values.json) write(io.stdout, JSON.stringify({ session: sessionId, checkpoints }));
      else if (!checkpoints.length) write(io.stdout, `Session ${sessionId} has no checkpoints: nothing changed files in it.`);
      else write(io.stdout, [`Checkpoints of session ${sessionId}, oldest first:`, ...checkpoints.map((checkpoint) => `  ${checkpoint.id}  ${checkpoint.at}  before ${checkpoint.tool} in ${checkpoint.thread}`)].join("\n"));
      return 0;
    }
    const rewind = await surface.lether.rewind(to, { dryRun: Boolean(values["dry-run"]) });
    if (values.json) {
      write(io.stdout, JSON.stringify(rewind));
      return 0;
    }
    const outcome = !rewind.changes.length ? "changes nothing: the files already match it."
      : values["dry-run"] ? "would change:" : "changed:";
    write(io.stdout, [
      `Rewind to ${rewind.checkpoint.id} (before ${rewind.checkpoint.tool}, ${rewind.checkpoint.at}) ${outcome}`,
      ...rewind.changes.map((change) => `  ${change}`),
      ...(values["dry-run"] && rewind.diff ? ["", rewind.diff] : []),
      ...(rewind.undo ? ["", `The files as they were are kept as ${rewind.undo.id}: lether rewind --to ${rewind.undo.id} undoes this.`] : []),
    ].join("\n"));
    return 0;
  } catch (cause) {
    write(io.stderr, `lether: ${message(cause)}`);
    return 1;
  } finally {
    await surface.close("rewind finished");
  }
}
