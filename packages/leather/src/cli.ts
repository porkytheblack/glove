import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Conversation, FoundryApproval } from "glove-foundry";
import { loadConfig } from "./config.js";
import { LineReader } from "./line-reader.js";
import { startEngine, type Engine } from "./engine.js";
import { chooseModel } from "./models.js";
import { packageDir } from "./paths.js";
import { listSessions, newSession, runTurn, type Mode, type TurnHandlers } from "./session.js";
import { bold, cyan, describeApproval, dim, green, printToolEnd, printToolStart, red, yellow } from "./terminal.js";

const HELP = `${bold("leather")}: a coding agent for the project you are in

Usage
  leather                      start a session in this project
  leather -c, --continue       continue the latest session
  leather -s, --session <id>   continue a session
  leather run [options] <msg>  send one message, print the reply, exit
      --plan                   read-only: investigate and plan, change nothing
      --yes                    approve every request (otherwise denied when not interactive)
  leather sessions             list this project's sessions
  leather serve [--host h] [--port p]
                               serve the HTTP API and inspector for this project

In a session
  /plan, /build                switch mode (plan reads only; build changes files)
  /new                         start a new session
  /sessions                    list sessions;  /resume <id> to switch
  /help, /exit
  Ctrl-C                       stop the current turn; twice at the prompt to quit

Config: leather.json at the project root, ~/.config/leather/config.json for you.
Model: LEATHER_MODEL or "model" (provider/model); default from the API key you have.`;

async function version(): Promise<string> {
  return (JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")) as { version: string }).version;
}

function titleOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function sessionLine(conversation: Conversation, current?: string): string {
  const mark = conversation.id === current ? green("▸") : " ";
  const when = new Date(conversation.updatedAt).toLocaleString();
  return `${mark} ${dim(conversation.id)}  ${conversation.title ?? dim("(untitled)")}  ${dim(when)}`;
}

/** Puts an approval to the person at the terminal. "a" allows the same tool for the rest of the session. */
function askHandler(input: LineReader, alwaysAllowed: Set<string>) {
  return async (approval: FoundryApproval): Promise<"approve" | "deny"> => {
    if (alwaysAllowed.has(approval.toolName)) return "approve";
    process.stdout.write(`\n${describeApproval(approval)}\n`);
    for (;;) {
      const line = await input.ask(`${yellow("?")} [y]es  [n]o  [a]lways for ${approval.toolName} this session: `);
      if (line === null) return "deny";
      const answer = line.trim().toLowerCase();
      if (answer === "y" || answer === "yes") return "approve";
      if (answer === "n" || answer === "no" || answer === "") return "deny";
      if (answer === "a" || answer === "always") {
        alwaysAllowed.add(approval.toolName);
        return "approve";
      }
    }
  };
}

function streamHandlers(onApproval: TurnHandlers["onApproval"]): TurnHandlers {
  let atLineStart = true;
  return {
    onText(delta) {
      process.stdout.write(delta);
      atLineStart = delta.endsWith("\n");
    },
    onToolStart(tool) {
      if (!atLineStart) process.stdout.write("\n");
      printToolStart(tool);
      atLineStart = true;
    },
    onToolEnd: printToolEnd,
    onCompaction() {
      process.stdout.write(`\n${dim("(compacting the session to make room)")}\n`);
    },
    onApproval,
  };
}

/** Tests drive the real CLI with a scripted model (LEATHER_DEMO=1, LEATHER_DEMO_SCRIPT). */
const demoContext = (): Record<string, unknown> =>
  process.env.LEATHER_DEMO === "1" && process.env.LEATHER_DEMO_SCRIPT ? { demo: process.env.LEATHER_DEMO_SCRIPT } : {};

/** Fails before any session is made when no model can be used. */
async function requireModel(engine: Engine): Promise<string> {
  if (demoContext().demo) return `demo/${String(demoContext().demo)}`;
  const choice = chooseModel(await loadConfig(engine.root));
  return `${choice.provider}/${choice.model}`;
}

async function turn(engine: Engine, conversation: Conversation, text: string, mode: Mode, handlers: TurnHandlers, signal?: AbortSignal) {
  const result = await runTurn(engine, conversation.id, text, mode, handlers, signal, demoContext());
  process.stdout.write("\n");
  if (result.status === "failed") process.stdout.write(`${red("✗")} ${result.error ?? "The run failed."}\n`);
  if (result.status === "cancelled") process.stdout.write(`${yellow("■")} stopped\n`);
  if (result.status === "suspended") process.stdout.write(`${yellow("…")} waiting on an approval; answer it and the run picks up where it stopped\n`);
  return result;
}

async function interactive(engine: Engine, resume?: string, continueLatest = false): Promise<void> {
  const sessions = await listSessions(engine);
  let conversation: Conversation | undefined = resume
    ? sessions.find((item) => item.id === resume || item.id.endsWith(resume))
    : continueLatest ? sessions[0] : undefined;
  if (resume && !conversation) throw new Error(`No session ${resume} in this project. See leather sessions.`);
  let mode: Mode = "build";
  const alwaysAllowed = new Set<string>();

  const input = new LineReader();
  const rl = input.rl;
  let active: AbortController | undefined;
  let lastInterrupt = 0;
  rl.on("SIGINT", () => {
    if (active) {
      active.abort();
      return;
    }
    if (Date.now() - lastInterrupt < 1_500) {
      rl.close();
      return;
    }
    lastInterrupt = Date.now();
    process.stdout.write(dim("\n(Ctrl-C again to quit)\n"));
    rl.prompt();
  });

  const model = await requireModel(engine);
  process.stdout.write(`${bold("leather")} ${dim(`v${await version()}`)}  ${engine.root}\n${dim(`model ${model}`)}\n`);
  if (conversation) process.stdout.write(dim(`resuming ${conversation.title ?? conversation.id}\n`));
  process.stdout.write(dim("/help for commands\n"));

  for (;;) {
    process.stdout.write("\n");
    const line = await input.read(`${mode === "plan" ? cyan("plan") : green("build")} ${bold("›")} `);
    if (line === null) break;
    const text = line.trim();
    if (!text) continue;
    if (text.startsWith("/")) {
      const [command, argument] = text.slice(1).split(/\s+/, 2);
      if (command === "exit" || command === "quit") break;
      if (command === "help") process.stdout.write(`${HELP}\n`);
      else if (command === "plan" || command === "build") {
        mode = command;
        process.stdout.write(dim(mode === "plan" ? "plan mode: reads and plans, changes nothing\n" : "build mode: changes files and runs commands\n"));
      } else if (command === "new") {
        conversation = undefined;
        process.stdout.write(dim("new session\n"));
      } else if (command === "sessions") {
        for (const item of await listSessions(engine)) process.stdout.write(`${sessionLine(item, conversation?.id)}\n`);
      } else if (command === "resume") {
        const found = (await listSessions(engine)).find((item) => argument && (item.id === argument || item.id.endsWith(argument)));
        if (found) {
          conversation = found;
          process.stdout.write(dim(`resumed ${found.title ?? found.id}\n`));
        } else process.stdout.write(red(`no session ${argument ?? ""}\n`));
      } else process.stdout.write(red(`unknown command /${command}; /help lists them\n`));
      continue;
    }
    conversation ??= await newSession(engine, titleOf(text));
    active = new AbortController();
    try {
      await turn(engine, conversation, text, mode, streamHandlers(askHandler(input, alwaysAllowed)), active.signal);
      conversation = (await listSessions(engine)).find((item) => item.id === conversation!.id) ?? conversation;
    } catch (error) {
      process.stdout.write(`\n${red("✗")} ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      active = undefined;
    }
  }
  input.close();
}

async function once(engine: Engine, text: string, mode: Mode, yes: boolean, resume?: string): Promise<number> {
  await requireModel(engine);
  const conversation = resume
    ? (await listSessions(engine)).find((item) => item.id === resume || item.id.endsWith(resume))
    : await newSession(engine, titleOf(text));
  if (!conversation) throw new Error(`No session ${resume} in this project.`);
  const input = process.stdin.isTTY && !yes ? new LineReader() : undefined;
  const onApproval = input
    ? askHandler(input, new Set())
    : async (approval: FoundryApproval) => {
        process.stdout.write(`\n${describeApproval(approval)}\n${yes ? green("approved (--yes)") : red("denied (not interactive; pass --yes to allow)")}\n`);
        return yes ? ("approve" as const) : ("deny" as const);
      };
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  try {
    const result = await turn(engine, conversation, text, mode, streamHandlers(onApproval), controller.signal);
    process.stderr.write(dim(`session ${conversation.id}\n`));
    return result.status === "completed" ? 0 : 1;
  } finally {
    input?.close();
  }
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      continue: { type: "boolean", short: "c" },
      session: { type: "string", short: "s" },
      plan: { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      host: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${await version()}\n`);
    return 0;
  }
  const [command, ...rest] = positionals;

  if (command === "serve") {
    const host = values.host ?? "127.0.0.1";
    const port = Number(values.port ?? 4150);
    const engine = await startEngine(process.cwd(), { serve: { host, port } });
    process.stdout.write(`${bold("leather")} serving ${engine.root}\n  API and inspector: ${cyan(engine.url ?? "")}\n  project instance: ${engine.project.id}\n`);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    await engine.stop();
    return 0;
  }

  if (command && !["run", "sessions"].includes(command)) {
    process.stderr.write(`Unknown command "${command}".\n\n${HELP}\n`);
    return 2;
  }

  const engine = await startEngine(process.cwd());
  try {
    if (command === "sessions") {
      const sessions = await listSessions(engine);
      if (!sessions.length) process.stdout.write(dim("No sessions yet.\n"));
      for (const item of sessions) process.stdout.write(`${sessionLine(item)}\n`);
      return 0;
    }
    if (command === "run") {
      const text = rest.join(" ").trim() || (!process.stdin.isTTY ? (await readStdin()).trim() : "");
      if (!text) throw new Error("leather run needs a message.");
      return await once(engine, text, values.plan ? "plan" : "build", values.yes ?? false, values.session ?? (values.continue ? (await listSessions(engine))[0]?.id : undefined));
    }
    await interactive(engine, values.session, values.continue ?? false);
    return 0;
  } finally {
    await engine.stop();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
