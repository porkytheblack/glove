import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createTerminals, MemoryTerminalStore } from "../src/index";

const root = fileURLToPath(new URL("..", import.meta.url));
const readme = await readFile(`${root}README.md`, "utf8");
const blocks = (language: string) => [...readme.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"))].map((block) => block[1]!);

/** What the README leaves to its reader. */
const READERS_OWN = `
declare const model: import("glove-core").ModelAdapter;
declare const store: import("glove-core").StoreAdapter;
declare const url: string;
declare const link: (terminal: import("glove-terminals").StoredTerminal) => string;
declare const queue: { add(job: { agent: string; note: string; id?: string }): Promise<void> };
declare function signedIn(request: Request): Promise<{ id: string; name: string } | undefined>;
declare function accessOf(request: Request, agent: string): import("glove-terminals/http").TerminalAccessDecision;
declare function assistant(agent: string): Promise<{ terminals: import("glove-terminals").AgentTerminals }>;
declare function sendMessage(text: string): Promise<void>;
`;
const POSTGRES = `declare module "pg" { export class Pool { query(text: string, values?: unknown[]): Promise<{ rowCount: number | null; rows: any[] }> } }`;

/** What the compiler says of one module made of these parts. */
function problemsIn(...parts: string[]): string[] {
  const { config } = ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
  const files = new Map([[`${root}readme.ts`, parts.join("\n")], [`${root}pg.d.ts`, POSTGRES]]);
  const host = ts.createCompilerHost({ ...options });
  const { fileExists, readFile: read, getSourceFile } = host;
  host.fileExists = (path) => files.has(path) || fileExists(path);
  host.readFile = (path) => files.get(path) ?? read(path);
  host.getSourceFile = (path, version, ...more) => files.has(path) ? ts.createSourceFile(path, files.get(path)!, version) : getSourceFile(path, version, ...more);
  const program = ts.createProgram([...files.keys()], {
    ...options, noEmit: true, noUnusedLocals: false, noUnusedParameters: false, types: ["node"],
    paths: { "glove-terminals": [`${root}src/index.ts`], "glove-terminals/*": [`${root}src/*.ts`, `${root}src/*/index.ts`] },
  }, host);
  return ts.getPreEmitDiagnostics(program).map(({ file, start = 0, messageText }) => {
    const line = file ? file.text.slice(0, start).split("\n").length : 0;
    return `${file?.fileName.slice(root.length) ?? ""}:${line} ${file?.text.split("\n")[line - 1]?.trim() ?? ""}\n  ${ts.flattenDiagnosticMessageText(messageText, "\n  ")}`;
  });
}

describe("the README", () => {
  it("has code that fits the package", () => {
    assert.deepEqual(problemsIn(READERS_OWN, ...blocks("ts")), []);
  });

  it("shows terminals that open", async () => {
    const terminals = createTerminals({
      store: new MemoryTerminalStore(), agent: "ada", link: () => "https://ada.example/t/x",
      actions: { has: (tool) => tool === "book_bus" }, wake: async () => {}, tell: async () => {},
    });
    const [written] = blocks("text").flatMap((block) => /<terminal>\n([\s\S]*?)<\/terminal>/.exec(block)?.[1] ?? []);
    const [button] = blocks("yaml");
    const inputs = "    inputs: [{id: seats, kind: number, label: Seats}]\n    buttons:\n";
    for (const text of [written!, `title: Book?\ntabs:\n  - label: Bus\n${inputs}${button!.replace(/^/gm, "      ")}`]) {
      const reply = await terminals.open({ text });
      assert.ok(reply.ok, JSON.stringify(reply));
      assert.deepEqual(reply.leftOut, []);
    }
  });

  it("points at things that are there", () => {
    const anchors = new Set([...readme.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading!.toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-")));
    for (const [, target] of readme.matchAll(/\]\(([^)]+)\)/g)) {
      const [path, anchor] = target!.split("#");
      if (/^https?:/.test(target!)) continue;
      if (path) assert.ok(existsSync(`${root}${path}`), target);
      else assert.ok(anchors.has(anchor!), target);
    }
  });
});
