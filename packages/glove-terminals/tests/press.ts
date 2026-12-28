// One process of two that share a folder: it presses the same button ten times.
import { FileTerminalStore } from "../src/file";
import { owner } from "./helpers";
import { service } from "./service";

const [directory, id] = process.argv.slice(2) as [string, string];
const { terminals, woken } = service({ store: new FileTerminalStore({ directory }) });
const outcomes = await Promise.all(Array.from({ length: 10 }, (_, index) => terminals.act(id, {
  key: `${process.pid}-${index}`, revision: 1, acts: [{ act: "tap", tab: "early", button: "pick" }],
}, owner)));
await terminals.idle();
console.log(JSON.stringify({ answered: outcomes.filter((one) => one.outcome === "answered").length, woken: woken.length }));
terminals.stop();
