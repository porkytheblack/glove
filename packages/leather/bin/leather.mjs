#!/usr/bin/env node
// Leather's agent files are TypeScript, loaded by Foundry at run time through
// tsx; the CLI loads the same way.
import { register } from "tsx/esm/api";

register();
const { main } = await import("../src/cli.ts");
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`leather: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
