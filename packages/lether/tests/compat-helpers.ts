import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir } from "./helpers.js";

/** The fixture plugin, shaped like a public Claude Code plugin. */
export const RELEASE_TOOLS = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "compat", "release-tools");

/** A home directory of its own, so no test reads or writes the real one. */
export function tempHome(): string {
  return scratchDir("lether-home-");
}

export function writeTree(base: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
  return base;
}

export function skillFile(name: string, description: string, body = `# ${name}\n\nDo the ${name} thing.\n`, extra = ""): string {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}`;
}
