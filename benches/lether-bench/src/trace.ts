/**
 * A step-by-step trace of a model working through the suite: every model call
 * (latency, tokens, cache reads), every tool call it asked for and the result
 * it was shown, the time spent inside tools, and the gateway's decisions.
 * It is for finding where calls and time are wasted, not for scoring.
 *
 *   trace <model> <out.txt> [provider]     (provider defaults to openrouter)
 */
import { writeFileSync } from "node:fs";
import { createAdapter } from "glove-core";
import { runTask } from "./harness.js";
import { SUITE } from "./tasks/index.js";
import { VARIANTS } from "./variants.js";

const model = process.argv[2]!;
const out = process.argv[3]!;
const provider = process.argv[4] ?? process.env.LETHER_BENCH_PROVIDER ?? "openrouter";
if (!model || !out) { process.stderr.write("Usage: trace <model> <out.txt> [provider]\n"); process.exit(2); }
const lines: string[] = [];
const short = (v: unknown, n = 260) => { const s = typeof v === "string" ? v : JSON.stringify(v) ?? ""; return s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s; };
for (const variant of Object.values(VARIANTS)) {
  for (const task of SUITE) {
    const inner = createAdapter({ provider, model, cache: true });
    let modelMs = 0, n = 0;
    const seen = new Set<string>();
    const traced: any = {
      name: inner.name,
      setSystemPrompt: (s: string) => inner.setSystemPrompt(s),
      async prompt(request: any, notify: any, signal: any) {
        for (const message of request.messages) for (const r of message.tool_results ?? []) {
          const id = r.call_id ?? ""; if (seen.has(id)) continue; seen.add(id);
          lines.push(`    <- ${r.tool_name} [${r.result?.status ?? "?"}] ${short(r.result?.message ?? r.result?.data).replace(/\n/g, "⏎")}`);
        }
        const last = request.messages[request.messages.length - 1];
        if (last?.sender === "user" && last.text && !last.tool_results?.length) lines.push(`    USER: ${short(last.text, 600).replace(/\n/g, "⏎")}`);
        const t = performance.now();
        const res = await inner.prompt(request, notify, signal);
        const ms = performance.now() - t; modelMs += ms; n++;
        lines.push(`  #${n} model ${ms.toFixed(0)}ms in ${res.tokens_in} out ${res.tokens_out} cache ${res.cache_read_input_tokens ?? 0}`);
        for (const m of res.messages) {
          if (m.text) lines.push(`    SAY: ${short(m.text, 300).replace(/\n/g, "⏎")}`);
          for (const c of m.tool_calls ?? []) lines.push(`    -> ${c.tool_name} ${short(c.input_args, 300)}`);
        }
        return res;
      },
    };
    lines.push(`\n===== ${variant.name}/${task.id}`);
    const result = await runTask(task, { model: traced, variant, inputConvention: "inclusive", timeoutMs: 420_000, inspect: (lether) => {
      const calls = lether.calls();
      const toolMs = calls.reduce((s, c) => s + c.durationMs, 0);
      lines.push(`  tools: ${calls.length} calls, ${toolMs.toFixed(0)}ms in tools; decisions ${JSON.stringify(calls.reduce((a: any, c) => (a[c.decision + (c.ok ? "" : "/failed")] = (a[c.decision + (c.ok ? "" : "/failed")] ?? 0) + 1, a), {}))}`);
      lines.push(`  slowest tools: ${[...calls].sort((a, b) => b.durationMs - a.durationMs).slice(0, 4).map((c) => `${c.tool} ${c.durationMs.toFixed(0)}ms`).join(", ")}`);
    } });
    lines.push(`  RESULT solved ${result.solved} wall ${result.wallMs.toFixed(0)}ms modelMs ${modelMs.toFixed(0)} overheadMs ${(result.wallMs - modelMs).toFixed(0)} calls ${n} rounds ${result.gateRounds} fails ${JSON.stringify(result.checkFailures)}`);
    writeFileSync(out, lines.join("\n"));
    process.stderr.write(`${variant.name}/${task.id} done\n`);
  }
}
