import { Session, type SessionOptions } from "../src/index.js";
import { replExtension, runReplProgram, type ReplExtension, type ReplLimits } from "../src/repl/index.js";
import { tempProject, tempState } from "./helpers.js";

/** A project where one symbol is used in three files, with secrets beside it. */
export const REPL_PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ name: "cfg", version: "1.0.0", type: "module" }, null, 2),
  "src/config.ts": "// SENTINEL-CONFIG-BODY\nexport function parseConfig(text: string) {\n  return JSON.parse(text);\n}\n",
  "src/server.ts": "import { parseConfig } from \"./config.js\";\n// SENTINEL-SERVER-BODY\nexport const config = parseConfig(\"{}\");\n",
  "src/cli.ts": "import { parseConfig } from \"./config.js\";\n\n// SENTINEL-CLI-BODY\nconst a = parseConfig(\"{}\");\nconst b = parseConfig(\"[]\");\nexport { a, b };\n",
  "src/util.ts": "export const unrelated = 1;\n",
  ".env": "API_KEY=SENTINEL-SECRET-ENV\n",
  ".gitignore": "node_modules\n",
};

export function replSession(files: Record<string, string> = REPL_PROJECT, options: Partial<SessionOptions> = {}): Session {
  return new Session({ root: tempProject(files), stateDir: tempState(), ...options });
}

/** Run a program in the root thread of a session, with the default groups unless an extension is given. */
export function run(session: Session, code: string, limits: Partial<ReplLimits> = {}, extension: ReplExtension = replExtension()) {
  return runReplProgram(code, { session, thread: session.root, groups: extension.registry.groups(), limits });
}
