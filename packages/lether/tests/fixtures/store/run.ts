/**
 * Steps of the persistence tests that must run in a process of their own.
 *
 *   hold  <root> <home> <session>  open a session and keep it open
 *   turn1 <root> <home>            run turn one in a new session, then exit
 *   turn2 <root> <home>            continue the latest session with turn two
 *   die   <root> <home> <state>    start a turn and die in the middle of it; the caller
 *                                  owns <state>, since a killed process cleans up nothing
 */
import { createLether } from "../../../src/index.js";
import { openSession } from "../../../src/store/index.js";
import { ScriptedModel, tempState } from "../../helpers.js";
import { BASE, DYING, TURN_ONE, TURN_TWO, crashExtension } from "../../store-helpers.js";

const [mode, root, home, last] = process.argv.slice(2) as [string, string, string, string | undefined];

async function main(): Promise<void> {
  if (mode === "hold") {
    await openSession({ root, home, session: last! });
    console.log("held");
    setInterval(() => undefined, 1000);
    return;
  }
  if (mode === "turn1" || mode === "turn2") {
    const opened = await openSession({ root, home, session: mode === "turn1" ? "new" : "latest" });
    const model = new ScriptedModel({ root: mode === "turn1" ? TURN_ONE : TURN_TWO });
    const agent = createLether({ root, stateDir: tempState(), model, ...BASE, ...(opened.restore ? { restore: opened.restore } : {}), extensions: [opened.extension] });
    const result = await agent.run(mode === "turn1" ? "Fix sum." : "Check it still passes.");
    await agent.dispose();
    console.log(JSON.stringify({ sessionId: opened.sessionId, restored: !!opened.restore, result, seen: model.seenBy("root") }));
    return;
  }
  if (mode === "die") {
    const opened = await openSession({ root, home, session: "new" });
    console.log(JSON.stringify({ sessionId: opened.sessionId, pid: process.pid }));
    const agent = createLether({ root, stateDir: last!, model: new ScriptedModel(DYING), ...BASE, extensions: [opened.extension, crashExtension()] });
    await agent.run("Fix sum.");
    throw new Error("the turn should have killed this process");
  }
  throw new Error(`Unknown mode ${mode}`);
}

main().catch((cause: unknown) => {
  console.error(cause);
  process.exit(1);
});
