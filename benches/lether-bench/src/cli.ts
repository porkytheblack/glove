/**
 * lether-bench command line.
 *
 *   bench [--scripted] [--variants baseline,full] [--tasks id,id] [--out dir] [--name base]
 *         [--provider id] [--model name] [--timeout seconds] [--keep] [--skills on|off]
 *   compare <a.json> <b.json> [--a-variant name] [--b-variant name]
 */
import { parseArgs } from "node:util";
import { createAdapter, providers, resolveProviderApiKey, type ModelSource } from "glove-core";
import { referenceModel, runSuite } from "./harness.js";
import { DEFAULT_RESULTS_DIR, compareFiles, toMarkdown, writeReport } from "./report.js";
import { SCRIPTED_LABEL, type InputConvention } from "./schema.js";
import { ALL_TASKS, SUITE, findTask } from "./tasks/index.js";
import { VARIANTS } from "./variants.js";

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const PROVIDER_HELP = (): string => [
  "No model is configured, and lether-bench never calls a model unless told which one.",
  "To measure a model, set:",
  "  LETHER_BENCH_PROVIDER  one of: " + Object.keys(providers).join(", "),
  "  LETHER_BENCH_MODEL     optional; the provider's default model otherwise",
  "  and the provider's API key variable, for example:",
  ...Object.values(providers).filter((def) => def.requiresApiKey !== false).map((def) => `    ${def.id.padEnd(11)} ${def.envVar}${def.fallbackEnvVars?.length ? ` (or ${def.fallbackEnvVars.join(", ")})` : ""}`),
  "(or pass --provider and --model). Variables in the repository's .env are read.",
  "To run offline with the scripted reference solvers instead: pnpm --filter lether-bench bench --scripted",
].join("\n");

/** The model from the command line or the environment, through glove-core's own adapter factory. */
function modelFromEnvironment(provider: string | undefined, model: string | undefined): { source: ModelSource; label: string; convention: InputConvention } {
  if (!provider) fail(PROVIDER_HELP());
  const def = providers[provider];
  if (!def) fail(`Unknown provider "${provider}". Known: ${Object.keys(providers).join(", ")}.`);
  if (def.requiresApiKey !== false && def.format !== "bedrock" && !resolveProviderApiKey(def)) {
    fail(`Provider ${def.name} needs an API key: set ${def.envVar}${def.fallbackEnvVars?.length ? ` (or ${def.fallbackEnvVars.join(", ")})` : ""}.`);
  }
  // Prompt caching on, as spec 16.1 says Lether's adapter is created.
  const adapter = createAdapter({ provider, ...(model ? { model } : {}), cache: true });
  // Anthropic and Bedrock report cache reads beside input tokens; OpenAI-style prompt_tokens include them.
  const convention: InputConvention = def.format === "anthropic" || def.format === "bedrock" ? "separate" : "inclusive";
  return { source: adapter, label: `${provider}/${model ?? def.defaultModel}`, convention };
}

async function run(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      scripted: { type: "boolean", default: false },
      variants: { type: "string", default: "baseline" },
      tasks: { type: "string" },
      out: { type: "string", default: DEFAULT_RESULTS_DIR },
      name: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      timeout: { type: "string" },
      keep: { type: "boolean", default: false },
      skills: { type: "string", default: "on" },
    },
  });
  const variants = values.variants.split(",").map((name) => name.trim()).filter(Boolean).map((name) => VARIANTS[name] ?? fail(`Unknown variant "${name}". Known: ${Object.keys(VARIANTS).join(", ")}.`));
  const wanted = values.tasks?.split(",").map((id) => id.trim()).filter(Boolean);
  const tasks = wanted ? wanted.map((id) => findTask(id) ?? fail(`Unknown task "${id}". Known: ${ALL_TASKS.map((task) => task.id).join(", ")}.`)) : SUITE;
  for (const task of tasks) {
    const problem = task.preflight?.();
    if (problem) fail(problem);
  }
  if (values.skills !== "on" && values.skills !== "off") fail("--skills is on or off.");
  const timeoutMs = values.timeout ? Number(values.timeout) * 1000 : undefined;
  if (timeoutMs !== undefined && !(timeoutMs > 0)) fail("--timeout is in seconds and must be positive.");

  const common = {
    tasks, variants,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(values.keep ? { keep: true } : {}),
    skills: values.skills as "on" | "off",
    onResult: (result: { task: string; variant: string; solved: boolean; gateRounds: number; modelCalls: number; wallMs: number }) =>
      process.stderr.write(`${result.variant}/${result.task}: ${result.solved ? "solved" : "NOT solved"}, ${result.modelCalls} model calls, ${result.gateRounds} gate rounds, ${(result.wallMs / 1000).toFixed(1)} s\n`),
  };
  let report;
  if (values.scripted) {
    process.stderr.write(`Running the reference solvers: ${SCRIPTED_LABEL}.\n`);
    report = await runSuite({ ...common, modelFor: referenceModel, scripted: true, modelLabel: "reference solvers" });
  } else {
    const { source, label, convention } = modelFromEnvironment(values.provider ?? process.env.LETHER_BENCH_PROVIDER, values.model ?? process.env.LETHER_BENCH_MODEL);
    report = await runSuite({ ...common, model: source, modelLabel: label, inputConvention: convention });
  }
  const written = writeReport(report, values.out, values.name);
  process.stdout.write(`${toMarkdown(report)}\nWrote ${written.json}\nWrote ${written.markdown}\n`);
}

function compareCommand(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { "a-variant": { type: "string" }, "b-variant": { type: "string" } },
  });
  if (positionals.length !== 2) fail("Usage: compare <a.json> <b.json> [--a-variant name] [--b-variant name]");
  process.stdout.write(compareFiles(positionals[0]!, positionals[1]!, {
    ...(values["a-variant"] ? { variantA: values["a-variant"] } : {}),
    ...(values["b-variant"] ? { variantB: values["b-variant"] } : {}),
  }));
}

const [command, ...rest] = process.argv.slice(2);
// pnpm passes a literal "--" through when arguments follow the script name.
const args = rest.filter((arg, index) => !(arg === "--" && index === 0));
try {
  if (command === "run") await run(args);
  else if (command === "compare") compareCommand(args);
  else fail("Usage: cli.ts run [options] | cli.ts compare <a.json> <b.json>");
} catch (cause) {
  fail(cause instanceof Error ? cause.stack ?? cause.message : String(cause), 1);
}
