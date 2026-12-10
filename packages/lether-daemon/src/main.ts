#!/usr/bin/env node
/**
 * The letherd command. Parses flags, starts the daemon (and the Foundry
 * bridge with --foundry), and stops cleanly on SIGINT or SIGTERM. It prints
 * where it listens, never the token: clients read that from daemon.json.
 */
import { parseArgs } from "node:util";
import { startDaemon } from "./daemon.js";
import { daemonFile } from "./daemon-file.js";
import { startFoundryBridge } from "./foundry/bridge.js";
import { modelsFromSpecs, parseModelSpec, type ModelSpec } from "./models.js";

const USAGE = `Usage: letherd --root <dir> [--root <dir> ...] [options]

  --root <dir>                 A project root sessions may open (repeatable). None: every root is refused.
  --provider <name>            Model provider for createAdapter (or LETHER_PROVIDER).
  --model <id>                 Model id (or LETHER_MODEL).
  --model-alias <name=p:m>     A named model a session may ask for (repeatable).
  --vision, --no-vision        The default model takes images (or "vision" in settings; default off):
                               read then shows it the PNG, JPEG, GIF and WebP files it reads.
  --vision-model <name>        A --model-alias whose model takes images (repeatable). A session or
                               child thread on any other alias is never sent an image.
  --max-output-tokens <n>      Build every model adapter with this output-token cap and tell Lether
                               the same limit, so a reply cut off at it is recognised. Default: the
                               provider's own cap, and only a reported stop reason marks a cut-off.
  --port <n>                   Default 0 (any free port).
  --host <addr>                Default 127.0.0.1.
  --allow-non-loopback         Allow --host to be a non-loopback address.
  --allowed-origin <origin>    A browser origin allowed to call the API (repeatable). Default none.
  --home <dir>                 Default: your home directory.
  --max-sessions <n>           Default 16.
  --idle-minutes <n>           Close sessions idle this long. Default 30; 0 turns it off.
  --interaction-timeout <s>    Deny approvals nobody answers in this many seconds. Default: wait.
  --unattended-timeout <s>     Cancel approvals and questions after this many seconds with no client
                               attached (no event stream, no poll of /pending). Default 60; 0: wait.
  --no-persist                 Do not save sessions.
  --foundry                    Also serve Glove Foundry's API for Lether sessions.
  --foundry-port <n>           Default 0.
`;

function positiveInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a non-negative integer.`);
  return Number(value);
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string", multiple: true },
      provider: { type: "string" },
      model: { type: "string" },
      "model-alias": { type: "string", multiple: true },
      "max-output-tokens": { type: "string" },
      vision: { type: "boolean" },
      "no-vision": { type: "boolean" },
      "vision-model": { type: "string", multiple: true },
      port: { type: "string" },
      host: { type: "string" },
      "allow-non-loopback": { type: "boolean" },
      "allowed-origin": { type: "string", multiple: true },
      home: { type: "string" },
      "max-sessions": { type: "string" },
      "idle-minutes": { type: "string" },
      "interaction-timeout": { type: "string" },
      "unattended-timeout": { type: "string" },
      "no-persist": { type: "boolean" },
      foundry: { type: "boolean" },
      "foundry-port": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const provider = values.provider ?? process.env.LETHER_PROVIDER;
  if (!provider) {
    process.stderr.write(`letherd: name a model provider with --provider or LETHER_PROVIDER.\n\n${USAGE}`);
    return 2;
  }
  const model = values.model ?? process.env.LETHER_MODEL;
  const maxTokens = positiveInt(values["max-output-tokens"], "--max-output-tokens");
  if (maxTokens === 0) throw new Error("--max-output-tokens must be at least 1.");
  const cap = maxTokens !== undefined ? { maxTokens } : {};
  const defaults: ModelSpec = { provider, ...(model ? { model } : {}), ...cap };
  const named: Record<string, ModelSpec> = {};
  for (const alias of values["model-alias"] ?? []) {
    const at = alias.indexOf("=");
    if (at <= 0) throw new Error(`--model-alias expects name=provider:model, got ${JSON.stringify(alias)}.`);
    named[alias.slice(0, at)] = { ...parseModelSpec(alias.slice(at + 1)), ...cap };
  }
  if (values.vision && values["no-vision"]) throw new Error("Give --vision or --no-vision, not both.");
  const visionModels = values["vision-model"] ?? [];
  for (const name of visionModels) if (!Object.hasOwn(named, name)) throw new Error(`--vision-model ${name}: name a --model-alias.`);
  const vision = values.vision ? true : values["no-vision"] ? false : undefined;
  const surface = {
    ...(maxTokens !== undefined ? { outputLimit: maxTokens } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(visionModels.length ? { visionModels } : {}),
  };
  const idleMinutes = positiveInt(values["idle-minutes"], "--idle-minutes");
  const timeout = positiveInt(values["interaction-timeout"], "--interaction-timeout");
  const unattended = positiveInt(values["unattended-timeout"], "--unattended-timeout");
  const daemon = await startDaemon({
    ...(values.home ? { home: values.home } : {}),
    ...(values.host ? { host: values.host } : {}),
    ...(values.port ? { port: positiveInt(values.port, "--port")! } : {}),
    ...(values["allow-non-loopback"] ? { allowNonLoopback: true } : {}),
    roots: values.root ?? [],
    resolveModel: modelsFromSpecs(defaults, named),
    ...(values["allowed-origin"] ? { allowedOrigins: values["allowed-origin"] } : {}),
    ...(values["max-sessions"] ? { maxSessions: positiveInt(values["max-sessions"], "--max-sessions")! } : {}),
    ...(idleMinutes !== undefined ? { idleMs: idleMinutes * 60_000 } : {}),
    ...(timeout !== undefined ? { interactionTimeoutMs: timeout * 1000 } : {}),
    ...(unattended !== undefined ? { unattendedMs: unattended * 1000 } : {}),
    ...(values["no-persist"] ? { persist: false } : {}),
    ...(Object.keys(surface).length ? { surface } : {}),
  });
  try {
    if (values.foundry) {
      const port = positiveInt(values["foundry-port"], "--foundry-port");
      await startFoundryBridge(daemon, { ...(port !== undefined ? { port } : {}) });
    }
  } catch (cause) {
    await daemon.close().catch(() => undefined);
    throw cause;
  }
  if (!daemon.sessions.allowedRoots().length) process.stderr.write("letherd: no --root given, so every session will be refused.\n");
  process.stdout.write(`${JSON.stringify({ url: daemon.url, pid: process.pid, file: daemonFile(daemon.home), ...(daemon.info.foundryPort ? { foundry: `http://127.0.0.1:${daemon.info.foundryPort}` } : {}) })}\n`);

  return await new Promise<number>((resolveExit) => {
    let stopping = false;
    const stop = (signal: NodeJS.Signals) => {
      if (stopping) return;
      stopping = true;
      process.stderr.write(`letherd: ${signal}, closing sessions.\n`);
      daemon.close().then(() => resolveExit(0), (error: unknown) => {
        process.stderr.write(`letherd: ${error instanceof Error ? error.message : String(error)}\n`);
        resolveExit(1);
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    process.stderr.write(`letherd: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
