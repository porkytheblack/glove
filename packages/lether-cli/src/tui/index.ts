import type { RunTui } from "../contract.js";

/** The terminal interface. Not built yet: it says so and exits 2. */
export const runTui: RunTui = async ({ stdout }) => {
  stdout.write("lether: the terminal interface is not built yet. Use -p \"<prompt>\" for a headless run.\n");
  return 2;
};
