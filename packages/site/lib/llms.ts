// The machine-readable surface of the docs.
//
// `/llms.txt` is the index — generated from the same nav tree the sidebar
// renders, so a new page appears here the moment it is added to docs-nav.ts.
// `/llms-full.txt` is the hand-written condensed reference: enough for a model
// to write correct Glove code without fetching anything else.

import { posts } from "./blog";
import { docsSections } from "./docs-nav";
import { foundrySections } from "./foundry-nav";
import { FOUNDRY_LLMS_FULL } from "./foundry-llms";
import { absolute, layers, partsOf, primitivesOf } from "./primitives";

export const SITE_URL = "https://glove.dterminal.net";

/**
 * The three layers and sixteen parts, then every primitive as
 * "about to build X → use Y", from lib/primitives.ts. Shared by /llms.txt and
 * /llms-full.txt so a model reads the same map a person sees at /docs/primitives.
 */
export function primitivesMarkdown(heading = "##"): string {
  const out: string[] = [];
  out.push(`${heading} The model: three layers, sixteen parts`);
  out.push("");
  out.push(
    "Every agent harness (coding agent, personal assistant, support desk, voice agent, research tool) " +
      "answers the same questions. Glove has a primitive for each; Glove Foundry adds the system layer; " +
      "Kuiper adds production. Before writing infrastructure for an agent, find the part it belongs to " +
      "and use the primitive below.",
  );
  out.push("");
  for (const layer of layers) {
    const names = partsOf(layer.id).map((part) => `${part.name} (${part.question})`).join("; ");
    out.push(`- **${layer.name}: ${layer.owner}.** ${layer.claim} Parts: ${names}.`);
  }
  out.push("");
  out.push(`${heading} Before you build it, use the primitive`);
  out.push("");
  out.push("Format: instead of building X → use this primitive (package): smallest call. What you get. Docs link.");
  for (const layer of layers) {
    for (const part of partsOf(layer.id)) {
      out.push("");
      out.push(`${heading}# ${part.name} (${layer.owner}): ${part.question}`);
      out.push("");
      for (const primitive of primitivesOf(part.id)) {
        out.push(
          `- Instead of ${primitive.insteadOf} → **${primitive.name}** (${primitive.pkg}): ` +
            `\`${primitive.api}\`. ${primitive.gives} ${absolute(primitive.href, SITE_URL)}`,
        );
      }
    }
  }
  return out.join("\n");
}

/** llms.txt — the index, per the llmstxt.org convention. */
export function buildLlmsTxt(): string {
  const out: string[] = [];

  out.push("# Glove");
  out.push("");
  out.push(
    "> Glove is an open-source TypeScript stack of primitives for building agent harnesses: coding agents, " +
      "personal assistants, support desks, voice agents, research tools and multi-agent workforces. " +
      "glove-core is the harness itself (the agent loop, Zod-validated tools, runtime context, stores, a display " +
      "stack that renders UI and waits for people, model adapters for every major provider). Capability packages " +
      "add memory, forms, goals, facts, caches (tables an agent designs), working environments, JS/Python/Lisp REPLs, " +
      "browsers and sandboxes, MCP, terminals (screens people answer with a tap), a vault for secrets the agent never sees, " +
      "voice, realtime speech, image and video workflows, classifiers and agent mesh. Glove Foundry (glove-foundry) " +
      "turns harnesses into a running system: file-routed definitions, persisted instances and conversations, " +
      "schedules and sleep, inbound channels, approvals, a typed client, REST and OpenAI-compatible APIs and an " +
      "inspector. Kuiper (https://kuiper.sh) deploys a Foundry folder to production with no Dockerfile.",
  );
  out.push("");
  out.push(
    "Most of what an agent needs already exists as a primitive. Read the map below before writing a job queue, " +
      "an approvals table, a conversations table, a summariser, a webhook dispatcher, browser click tools or a " +
      "pause-and-ask-the-user protocol: each one is already built.",
  );
  out.push("");
  out.push("## Start here");
  out.push("");
  out.push(`- [First principles](${SITE_URL}/docs/first-principles): the parts every harness is made of, how they connect, and the rules Glove's primitives follow.`);
  out.push(`- [Primitives map](${SITE_URL}/docs/primitives): every primitive, grouped by part, with what it replaces.`);
  out.push(`- [Build it up](${SITE_URL}/docs/build/loop): eight steps from one tool to a deployed Foundry system on Kuiper.`);
  out.push(`- [Harness blueprints](${SITE_URL}/docs/harnesses): coding, personal, support, voice, research and multi-agent harnesses as bills of primitives.`);
  out.push(`- [Realtime agents](${SITE_URL}/docs/realtime): start new realtime voice or multimodal agents with glove-realtime (OpenAI Realtime, Gemini Live, GPT-Live, ElevenLabs Realtime); includes goal-driven sales discovery, spontaneous events and GPT-Live host integration.`);
  out.push(`- [Foundry tutorial](${SITE_URL}/foundry/docs/tutorial): a complete multi-tenant support agent, step by step.`);
  out.push(`- [Deploy on Kuiper](${SITE_URL}/foundry/docs/kuiper): state on /data, an authorizer, the model gateway, email, browsers and sandboxes.`);
  out.push(`- [Build a factory](${SITE_URL}/foundry/docs/factories/tutorial): agents written in YAML, from an empty folder to two that work together. [Factory format](${SITE_URL}/foundry/docs/factories/spec): every field.`);
  out.push(`- [Glove full reference](${SITE_URL}/llms-full.txt), [Foundry index](${SITE_URL}/foundry/llms.txt) and [Foundry full reference](${SITE_URL}/foundry/llms-full.txt)`);
  out.push("- [Kuiper for models](https://kuiper.sh/llms.txt): deploying and operating what you build.");
  out.push("- Agent skills for coding agents (glove, glove-foundry, kuiper): `npx skills add porkytheblack/glove`, or https://github.com/porkytheblack/glove/tree/main/.claude/skills");
  out.push("- Repository: https://github.com/porkytheblack/glove");
  out.push("");
  out.push(primitivesMarkdown());
  out.push("");
  out.push("## Key facts");
  out.push("");
  for (const fact of [
    "Everything is TypeScript + ESM. Tool inputs are Zod schemas. Every layer (model, store, display, subscriber, voice) is an adapter interface.",
    "Packages are independent: install glove-core plus only what you need. Foundry is optional and builds on the same agents and tools.",
    "In Foundry, composeAgent(...) only makes shared tools, apps and MCP servers available; an instance must install() them before they mount. Always-on tools go in defineAgent's tools field.",
    "Foundry's /v1/chat/completions and /v1/responses accept an agent instance id (or a definition route with exactly one instance) as `model`; reuse `user`, `conversation_id` or the x-foundry-conversation-id header to continue a conversation.",
    "Each Foundry run executes in its own process by default, or on a shared thread of Foundry's process with execution: { mode: \"single-process\" } in foundry.config.ts (runs start in milliseconds and use several cores; see /foundry/docs/deploy#one-process). Either way a store that returns a plain MemoryStore forgets earlier turns. Give agents a durable store (the starter templates ship lib/file-store.ts) — see /foundry/docs/persistence.",
    "Dynamic goals are exported by glove-memory/goals (glove-memory 1.2.0+); there is no glove-goals package. Shared evidence is glove-facts (0.1.0+).",
    "Runtime context defaults to transient iteration snapshots. Since glove-core 4.4, delivery can be iteration, request (frozen per request), or history (changed text saved before the next request). useGoalRunner accepts delivery; history-delivered goal progress is carried immediately by tool results and saved as a new snapshot at the next request boundary. Runnable proxies forward addContextProvider including its options, getRuntimeContext, emitEvent and notifyUserActivity.",
    "Use glove-realtime for new realtime agents, including voice-only agents with goals and spontaneous events. glove-voice-s2s remains the independent compatibility runtime for existing avatar, LiveKit and Foundry voiceCall integrations; it is not a layer beneath glove-realtime. Same-named provider adapters are not interchangeable.",
    "Forms support opt-in skippable: true and runner.skip(field, reason), exposed as glove_form_revise action=skip.",
    "Forms do not settle goals: call goals.update from a form step or checkpoint executor. record_fact only records unverified text; actions and outcomes need verified evidence recorded by host code.",
    "GloveVoice speaks every text_delta sentence by sentence; <speech> tag filtering is an example-level parser (examples/layered-voice speech-parser.ts), not a glove-voice option. Layered voice puts a fast front model on every turn and delegates tool work to a heavy worker over glove-mesh.",
    "glove-execution mounts browser scripts (execute_browser) and persistent sandboxes (execute_sandbox) onto existing agents without replacing their model. Backends: Station 3 (glove-execution/station), Kuiper (glove-execution/kuiper), and any Chrome over the DevTools Protocol with cdpBrowser({ sessions, guard }) from glove-execution/cdp. Foundry can host providers via stationDaemon from glove-foundry/station.",
    "glove-classifier adds structured-decision models (TypeSafe's Jev, open System One models, zero-shot scorers). Jev is not a chat model; never pass it to createAdapter.",
    "glove-terminals opens screens an agent describes as plain data (in its reply, between <terminal> and </terminal>, or with glove_terminal_open); an answer wakes the agent in a turn of its own. Terminals and caches are the successors to the display manager: prefer them for new screens, and keep pushAndWait for components you wrote and an answer the turn waits for. Permission questions still go through the display manager. Stores have no in-memory default: pass FileTerminalStore or your own.",
    "glove-vault: an agent writes { \"$vault\": \"vlt_…\" } in a tool call and never sees the value. For websites, a tool types the password into the page, and hideWhile: \"[data-vault]\" on cdpBrowser / kuiperBrowser shows the agent nothing of the page meanwhile.",
    "glove-core ships a vercel provider (Vercel AI Gateway) that reads AI_GATEWAY_API_KEY, falling back to VERCEL_OIDC_TOKEN.",
    "Live state belongs in glove.addContextProvider(() => text): default iteration snapshots are transient; choose request or history delivery explicitly when needed. Do not rebuild the system prompt each turn.",
    "Capability packages mount onto an existing agent (mountX(glove, …) / useX(glove, …)) and never replace its model or loop, so they compose.",
    "A subagent is a tool: glove.defineSubAgent({ name, description, factory }) registers glove_invoke_subagent. In Foundry, use defineSubagent, calls or glove_foundry_spawn.",
    "On Kuiper: point FileFoundryDataAdapter, transcripts and SQLite memory at /data; define requestAuthorization (Foundry refuses a public bind without it); call models with createAdapter({ provider, model, ...kuiper.models.glove(provider) }) from @kuiper-sh/sdk. A unit with a disk runs one copy, so schedules fire once.",
  ]) {
    out.push(`- ${fact}`);
  }
  out.push("");

  for (const section of docsSections) {
    out.push(`## ${section.title}`);
    if (section.blurb) {
      out.push("");
      out.push(section.blurb);
    }
    out.push("");
    for (const item of section.items) {
      const pkgs = item.packages?.length ? ` [${item.packages.join(", ")}]` : "";
      const summary = item.summary ? `: ${item.summary}` : "";
      out.push(`- [${item.label}](${SITE_URL}${item.href})${summary}${pkgs}`);
    }
    out.push("");
  }

  out.push("## Glove Foundry handbook");
  out.push("");
  for (const section of foundrySections) {
    for (const item of section.items) {
      out.push(`- [${item.label}](${SITE_URL}${item.href}): ${item.summary}`);
    }
  }
  out.push("");

  out.push("## Blog");
  out.push("");
  for (const post of [...posts].sort((a, b) => b.date.localeCompare(a.date))) {
    out.push(`- [${post.title}](${SITE_URL}/blog/${post.slug}): ${post.summary}`);
  }
  out.push("");

  return out.join("\n");
}

/** llms-full.txt — the condensed reference a coding model can work from. */
const CORE_LLMS_FULL = `# Glove — condensed reference for language models

Glove is an open-source TypeScript stack of primitives for building agent
harnesses: coding agents, personal assistants, support desks, voice agents and
more. You define capabilities as **tools**; the agent decides which to call and
in what order; Glove supplies everything around that loop. Docs: ${SITE_URL}.
Source: https://github.com/porkytheblack/glove.

This file is the whole framework in one place. Everything is TypeScript + ESM.
Tool input schemas are Zod schemas. It opens with the primitives map, so check
it before writing infrastructure an agent needs: it probably exists.

${"$"}{PRIMITIVES}

## 1. Mental model

- **Tool** — a name, a description (this is what the model reads), a Zod
  \`inputSchema\`, and an async \`do(input, display)\`. Registered with \`.fold()\`.
- **Agent loop** — prompt the model, run the tools it asks for, feed results
  back, repeat until it answers with text.
- **Terminals and caches** — a terminal is a screen the agent describes as data
  and people answer whenever, from a link; the answer starts a turn. A cache
  keeps the records those screens show. They are the successors to the display
  stack, where a tool pushes a component you wrote
  (\`display.pushAndForget()\` / \`display.pushAndWait()\`) and the turn waits.
- **Store** — where conversation state lives (\`StoreAdapter\`).
- **Adapters** — the seam at every layer: model, store, display, subscriber,
  voice. Swap the implementation, keep the app.

## 2. Install

\`\`\`bash
# Full-stack (Next.js App Router)
pnpm add glove-react glove-next zod

# Server-only (Node / CLI / worker)
pnpm add glove-core zod
\`\`\`

\`glove-core\` is a dependency of \`glove-react\`.

## 3. Server-side agent (glove-core)

\`\`\`ts
import { Glove, MemoryStore, createAdapter } from "glove-core";
import { z } from "zod";

const agent = new Glove({
  store: new MemoryStore("session-1"),
  model: createAdapter({ provider: "anthropic", model: "claude-sonnet-5-6", stream: true }),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: { compaction_instructions: "Summarize the conversation so far." },
})
  .fold({
    name: "get_weather",
    description: "Get current weather for a city",
    inputSchema: z.object({ city: z.string() }),
    async do(input) {
      return { status: "success", data: await weather.lookup(input.city) };
    },
  })
  .build();

const result = await agent.processRequest("What's the weather in Tokyo?");
\`\`\`

Observe it with a subscriber:

\`\`\`ts
agent.addSubscriber({
  async record(event, data) {
    if (event === "text_delta") process.stdout.write(data.text);
    if (event === "tool_use") console.log("→", data.name);
    if (event === "tool_use_result") console.log("←", data.result.status);
  },
});
\`\`\`

### Per-request control

Before every model request (between tool steps too) Glove asks your functions
which model, which compaction limits and which tools. Nothing is rebuilt.

\`\`\`ts
const agent = new Glove({
  model: () => (user.stage === "power" ? strong : fast),       // sync; called per request
  compaction_config: () => ({ compaction_instructions, compaction_context_limit: budget[user.plan] }),
  systemPrompt,                                                 // displayManager is optional
})
  .fold({ ...exportCsv, include: (tool, { messages }) => user.plan !== "free" }) // one tool
  .fold({ ...connectGmail, group: connectors })   // ToolGroup { include?, filter? }: a set, decided together
  .filterTools((tools, ctx) => (user.stage === "onboarding" ? tools.filter(isOnboarding) : tools)) // everything, last
  .build();
\`\`\`

- Order: each tool's \`include\`, then its group's \`include\` and \`filter\`, then \`filterTools\` in order added. ctx = { messages, tools, signal }. Filters only narrow; matched by name. A tool left out is refused if called. \`do\` gets ctx as its 5th argument. Its 6th is \`call\`: \`{ uid, id?, name }\`. \`uid\` is the tool call's id inside Glove (\`ToolCall.uid\`, \`ToolResult.call_uid\`, events \`uid\` / \`call_uid\`, permission requests \`toolCallUid\`): unique, never sent to a provider, the same across retries and across a suspended approval's resume. Provider ids (\`id\` / \`call_id\`) can repeat; match with \`toolResultAnswers(result, call)\`. The uid comes from an id source, in this order: \`toolCallIds: { newToolCallUid(call) }\` on the Glove config; else the store's \`newToolCallUid(call)\`; else \`defaultToolCallIds\` (random \`tc_…\`, browser and Node). Realtime, speech-to-speech and Foundry ask \`agent.toolCallIds\`. Multiplayer: \`actor\` on the Glove config (a value or a per-call function) sets \`call.actor\` \`{ instanceId, parents?, authority?, thread?, access? }\`; access dials are \`{ read, write }\` of \`none | mine | all\`, write never wider than read. Tools declare \`access: \"read\" | \"write\"\` and \`redact(result, { input, call })\` (may be async). \`recordOwners: new MemoryRecordOwnerStore()\` (or any \`{ claim(claims, scope?), owners(refs, scope?) }\`) on the config claims every record a successful call lists in \`result.records\` with \`action: \"created\"\` for the acting instance, before redact; the first claim wins and a failed claim leaves the record undetermined. Decide with \`await recordOwnershipOf(call, [{ app?, id }], stamps?)\` (\`mine\` | \`others\` | \`undetermined\`; no actor reads all as mine; stamps from \`recordStamp(call)\` are the fallback when no claim exists) and \`canRead\` / \`canWrite\`; \`call.ownership\` is the lookup it uses. Refuse with \`throw new ToolCallRefused(msg)\`. Every refusal emits \`tool_use_refused\` (reason permission | access | unavailable | tool). \`toolCallLedgerSubscriber(ledger)\` writes one row per call. See /docs/core#tool-call-actor and /foundry/docs/multiplayer.
- Mounters (\`mountMcp\`, glove-memory \`use*\`, \`useFacts\` 4th arg, \`mountMesh\`, \`mountWorkingEnvironment\`, \`mountDatabase\`, \`mountClassifier\`, \`mountImage\`, \`mountVideo\`, goal/form runners) take \`include\` / \`filter\` as one group.
- REPL mounts (\`mountJs\` / \`mountPy\` / \`mountLisp\`, browser/sandbox scripts) apply \`include(fn, ctx)\` / \`filter(fns, ctx)\` to the FUNCTIONS in scope per request; a scoped mount refuses \`discovery: "full"\`.
- \`glove.selectTools(tools, ctx)\` runs the same selection over any list.
- Adapters are primed with the system prompt before every request, so Gloves can share one adapter. Custom adapters: read the prompt before the first \`await\` in \`prompt()\`.
- Stage-specific instructions: a runtime context provider, not a rebuilt system prompt.
- Foundry: resolvers run per run; resolve \`model\` / \`maxTurns\` / \`compactionLimit\` / \`compactionInstructions\` to a function for per request. Definition \`filterTools(tools, ctx, run)\`. Programmatic REPL tools follow the agent's selection.

Docs: ${SITE_URL}/docs/per-request

### Deferred tools

\`deferred: true\` on a tool (\`fold\`, \`defineTool\`, \`ToolConfig\`) runs its \`do\` after the reply instead of when the model calls it. For effects that must come last: end a call, hand off, sign out, shut down. Not for tools whose result the model needs to answer.

\`\`\`ts
agent.fold({
  name: "end_call",
  description: "End the call. Call it, then say goodbye: it runs after your reply.",
  inputSchema: z.object({ reason: z.string() }),
  deferred: true,
  async do({ reason }) { await room.disconnect(reason); return { status: "success", data: "The call ended." }; },
});
\`\`\`

- \`RealtimeAgent\` does not check \`requiresPermission\` for any tool (it runs tools directly): keep gated tools out with \`excludeTools\`, or use \`RealtimeSession\`. A deferred tool that calls \`voice.stop()\` in \`GloveVoice\` should also set \`unAbortable: true\`, or its own result is recorded as aborted.
- At call time: permission and input are checked; the call is queued and answered with "Queued: end_call runs once this turn ends…" (a \`ToolResult\` with \`deferred: true\`). The loop carries on.
- At turn end: queued calls run in call order, after the final reply, before \`turn_end\` and before \`processRequest\` resolves. Permission is not asked again. A failing call does not fail the turn.
- The outcome is saved as a \`framework_context: "deferred_tools"\` message (\`<deferred_tool_results>\` text for the model, \`deferred_tool_results: ToolResult[]\` for hosts); \`isDeferredToolResultsMessage(message)\` recognises it.
- Aborted or failed turn: queued calls are dropped and recorded as \`aborted\`. A suspended turn keeps them for \`resumeToolCalls\`.
- \`agent.addDeferredToolGate?.(async (signal) => …)\` holds queued calls until the host says the reply was delivered (stream flushed, speech played). Returns a remover.
- Voice: \`GloveVoice\` waits for playback (its own gate); \`RealtimeSession\` (glove-realtime) runs the call when the reply to the acknowledgement is over; \`RealtimeAgent\` (glove-voice-s2s) when the speech after the acknowledgement stops, or after \`deferredToolReplyMs\` (5000). A barge-in drops the call in all three.
- Not a scheduler: the queue is in memory for one turn, with no persistence and nothing that runs a lost call after a restart (within the turn, a queued call that throws is still retried up to \`maxRetries\`). For work at a time ("tomorrow at 9", "in 30 days") or work that must survive a restart, use an ordinary tool that adds to a scheduler; Foundry agents have \`glove_foundry_schedule\` and \`glove_foundry_sleep\` built in.
- Events: \`tool_use_deferred\` when queued; \`tool_use_start\` + \`tool_use_result\` when it runs (one result per call id).

Docs: ${SITE_URL}/docs/deferred-tools

## 4. Full-stack (glove-next + glove-react)

\`\`\`ts
// app/api/chat/route.ts
import { createChatHandler } from "glove-next";
export const POST = createChatHandler({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
  cache: true,
});
\`\`\`

\`\`\`tsx
// lib/glove.ts
import { GloveClient } from "glove-react";
import { z } from "zod";

export const gloveClient = new GloveClient({
  endpoint: "/api/chat",
  systemPrompt: "You are a helpful weather assistant.",
  tools: [{
    name: "get_weather",
    description: "Get the current weather for a city.",
    inputSchema: z.object({ city: z.string() }),
    async do(input) { return await lookup(input.city); },
  }],
});

// app/providers.tsx  ("use client")
import { GloveProvider } from "glove-react";
export function Providers({ children }) {
  return <GloveProvider client={gloveClient}>{children}</GloveProvider>;
}

// app/page.tsx  ("use client")
import { useGlove, Render } from "glove-react";
export default function Chat() {
  const glove = useGlove();   // { timeline, streamingText, busy, sendMessage, stats, runnable }
  return <Render glove={glove} renderMessage={({ entry }) => <p>{entry.text}</p>} />;
}
\`\`\`

Timeline entries have \`kind\`: \`"user"\` | \`"agent_text"\` | \`"tool"\` | \`"terminal"\` (a screen from glove-terminals: \`{ id?, url?, draft? }\`; \`<Render renderTerminal={…}>\` draws it, its link by default; see glove-react/terminals).

## 5. Showing something and asking

Reach for a terminal (\`glove-terminals\`): the agent describes the screen, and
the answer starts a turn of its own. The display stack is the older way, for a
component you wrote whose answer the turn waits for:

\`\`\`ts
async do(input, display) {
  // Show UI, keep running.
  await display.pushAndForget({ renderer: "product_grid", input: results });

  // Show UI and SUSPEND until the user submits.
  const payment = await display.pushAndWait({ renderer: "payment_form", input: cart });
  return await orders.create(cart, payment);
}
\`\`\`

## 6. Model providers

\`createAdapter({ provider, model, stream })\` from \`glove-core/models/providers\`.

| provider | env var | default model |
| --- | --- | --- |
| openai | OPENAI_API_KEY | gpt-4.1 |
| anthropic | ANTHROPIC_API_KEY | claude-sonnet-5-6 |
| openrouter | OPENROUTER_API_KEY | anthropic/claude-sonnet-5.6 |
| vercel | AI_GATEWAY_API_KEY (or VERCEL_OIDC_TOKEN) | anthropic/claude-sonnet-5.6 |
| gemini | GEMINI_API_KEY | gemini-3.6-flash |
| minimax | MINIMAX_API_KEY | MiniMax-M2.5 |
| kimi | MOONSHOT_API_KEY | kimi-k2.5 |
| glm | ZHIPUAI_API_KEY | glm-4-plus |
| mimo | MIMO_API_KEY | mimo-v2.5 |
| bedrock | AWS_ACCESS_KEY_ID | global.anthropic.claude-sonnet-5-6 |
| ollama | (none) | user-specified |
| lmstudio | (none) | user-specified |

Options: \`reasoning: true | { effort, reasoningObject, extraBody, includeInText }\`
captures provider reasoning traces; \`cache: true | { ttl: "5m" | "1h" }\` enables
provider prompt caching. Cache usage is reported on every response as
\`cache_creation_input_tokens\` / \`cache_read_input_tokens\`.

## 7. Package map

| package | purpose |
| --- | --- |
| glove-core | runtime: agent loop, tools, models, stores, hooks/skills/subagents |
| glove-execution | portable browser/sandbox mounts; backends in glove-execution/station, /kuiper and /cdp (any Chrome); model stays on the agent |
| glove-foundry | file-routed application framework: definitions, instances, apps, transmissions, playbooks, schedules, conversations, runtime and inspector |
| glove-react | GloveClient, GloveProvider, useGlove, <Render>, defineTool, createRemoteStore |
| glove-next | createChatHandler — SSE streaming route handler |
| glove-voice | cascade voice: VAD → STT → agent → TTS, barge-in, push-to-talk |
| glove-voice-native | React Native / Expo mic capture, PCM playback, Silero VAD |
| glove-realtime | new realtime voice and multimodal agents: provider-owned sessions with Glove tools, goals, runtime context, events and persistence |
| glove-voice-s2s | compatibility voice runtime used by existing avatar, LiveKit and Foundry voiceCall integrations |
| glove-voice-avatar | live avatars over the S2S audio (Tavus echo, Anam passthrough) |
| glove-voice-livekit | LiveKit room transport + LiveKit-native avatars |
| glove-memory | entity graph, episodic timeline, resource filesystem, standing context, forms, dynamic goals (glove-memory/goals; no separate glove-goals package) |
| glove-classifier | classifier models (TypeSafe Jev, LLM-backed, cascades): typed noul/choice/score answers, agent tools, REPL/env/browser/Foundry integrations |
| glove-facts | scoped evidence, revisions and reusable links; preparation through a supplied Glove agent |
| glove-terminals | screens an agent describes as data and people answer once, by link: mount, web handler, page, stores, templates |
| glove-caches | tables an agent designs for records that last: checked writes, saved queries, design changes in steps |
| glove-vault | secrets an agent uses by reference: vault, executor process, keyholders, grants, owner's HTTP side |
| glove-scratchpad | expose tools as a relational database driven by one execute_sql tool |
| glove-sql | zero-dependency Postgres-subset SQL engine (scratchpad's default backend) |
| glove-vfs | one Vfs the working environment, memory resources and the REPLs share: backends, mounts, access policy, metadata, search |
| glove-working-environment | persistent sandboxed VFS: scripts, runs, artifacts |
| glove-env-fetch | HTTP requests, VFS downloads/uploads, host network policy and credential aliases |
| glove-env-secret | host keystore, scoped references and pluggable persistence outside VFS snapshots |
| glove-env-documents/-spreadsheets/-images/-slides/-zip/-media/-render/-motion/-ocr/-email/-base/-unlock | stdlib adapters for the working environment |
| glove-js / glove-python / glove-lisp | one eval tool over a shared ToolFn catalog |
| glove-egress | deprecated: measured, enforced egress boundary over that catalog |
| glove-image | agentic image generation: prompt pipeline, characters/scenes, refs, edit, assemble, cost |
| glove-video | agentic video production: temporal prompts, continuity, refs, review gate, resumable flows, cost |
| glove-mesh | direct/broadcast/ack messaging between agents |
| glove-continuum-signal | subprocess runtime: triggered (cold) and concurrent (warm) agents |
| glove-mcp | bridge Model Context Protocol servers in as tools |
| glove-sqlite | DEPRECATED SQLite store; bring your own StoreAdapter instead |

## 8. Capability packages — minimal correct usage

### glove-memory

\`\`\`ts
import {
  useMemoryReader, useEpisodicReader, useContext,
  InMemoryEntityAdapter, InMemoryEpisodicAdapter, InMemoryContextAdapter,
} from "glove-memory";

useMemoryReader(agent, new InMemoryEntityAdapter({ schema: ontology }));
useEpisodicReader(agent, new InMemoryEpisodicAdapter());
useContext(agent, new InMemoryContextAdapter());  // transient runtime snapshot before each model iteration
// Writes go to a SEPARATE curator instance: useMemoryCurator(curator, entities)
\`\`\`

Recommended shape: do not attach every memory tool to the main agent. Build one
subagent per retrieval task with \`defineSubAgent\`, attaching only the adapter
slice it needs, so token cost scales with role rather than ontology size. The
exception is \`useContext\` — keep that on the agent the user actually talks to.

Memory arrives in strata: a shared corpus the agent reads but must never change
(authored elsewhere, one copy for everyone) plus its own private store. They are
different adapters; \`layerEntity\` / \`layerEpisodic\` / \`layerResources\` /
\`layerContext\` merge a stack into one adapter of the ordinary contract, so the
usual \`use*\` helpers fold the usual tools over it and the agent never learns
there are two stores. Exactly one \`access: "write"\` stratum per stack; reads
merge in layer order; writes route to the owning stratum and are refused when it
is read-only. Entity is the lossy one — edges cannot straddle strata, so model
cross-stratum associations as episode participants or resource links.

Narrow what the agent may do two independent ways, meant to be combined.
\`{ tools: { allow, deny } }\` on any \`use*\` helper picks which tools are folded,
so the affordance never reaches the model. \`withResourceAccess(adapter, policy)\`
gates the resource filesystem by path — \`"write"\`, \`"read"\` (mutations refused),
\`"none"\` (invisible, filtered out of listings and search) over prefix or glob
rules that cascade last-match-wins — so a write into a read-only folder is
refused whichever tool asks.

### glove-memory forms — structured collection over a conversation

The fifth subsystem. Definitions are CODE (zod schemas, gate closures and
executors in one builder chain); the agent never reads them, only a projection
of evaluated state.

\`\`\`ts
import { z } from "zod";
import { defineForm } from "glove-memory/forms";

export const travelClaim = defineForm({
  id: "travel-claim", version: 1,
  name: "Travel reimbursement claim",
  description: "Claimant, trip, travel and approval details.",
  conduct: "Conversational — one or two questions at a time.",
})
  .step("claimant", { title: "Claimant", preview: "name, staff id, email" }, (s) =>
    s.field("fullName", { schema: z.string().min(2), label: "Full name" })
     .field("email", { schema: z.string().email(), label: "Work email" }),
  )
  .step("travel", { title: "Travel", preview: "mileage or ticket",
                    when: (v, s) => s.stepComplete("claimant") }, (s) =>
    s.field("mode", { schema: z.enum(["car", "rail", "air"]), label: "Mode" })
     .field("mileage", { schema: z.number().int().min(1).optional(),
                         label: "Miles driven",
                         when: (v) => v.mode === "car" }),
  )
  .checkpoint("policy-cap", {
    when: (v) => typeof v.total === "number" && v.total > 750,
    blocking: true,
    run: () => ({ fail: "Over the limit — needs Finance pre-approval." }),
  })
  .onComplete(async (ctx) => { await ctx.memory.upsertNode("Person", { name: ctx.values.fullName }); })
  .build();
\`\`\`

Wiring:

\`\`\`ts
import { FormRegistry } from "glove-memory/forms";
import { useFormRunner, useFormReader, InMemoryFormAdapter } from "glove-memory";

const registry = new FormRegistry().register("travel-claim", {
  name: "…", description: "…",
  load: () => import("./forms/travel-claim").then((m) => m.travelClaim),  // lazy
});

const { runner } = useFormRunner(glove, new InMemoryFormAdapter({ schema }), {
  registry, subject: conversationId,
  memory: { entity, episodic, resources, context },   // optional bridge
});
useFormReader(auditor, adapter, { registry });        // read-only history
\`\`\`

Rules that decide whether generated code is correct:

- **There is no \`required\` flag.** A field is optional iff its zod schema
  accepts \`undefined\`. The agent-readable \`type\` string is derived via
  \`z.toJSONSchema\`. Do not invent a field-type vocabulary.
- **Writes are never gated.** \`glove_form_fill\` accepts a patch of ANY field
  ids at any time; only zod can reject. Ids resolve case/punctuation-insensitively
  (\`full_name\` = \`Full name\` = \`fullName\`), with \`did_you_mean\` on a miss.
- **\`when\` is applicability, steps are ask order.** An inapplicable field is
  not asked and does not count toward completion, but a value given for it is
  kept as \`held\` and goes live again if the branch flips back. \`values\` =
  live entries; \`held\` = the rest; \`onComplete\` only ever sees \`values\`.
- **\`entries\` is an append-only log per field plus a cursor.** Corrections
  append. \`retract\` / \`undo\` / \`redo\` are cursor moves, reached by the model
  through \`glove_form_revise\`'s \`action\` param, not separate tools.
- **Explicit skips:** fields opt in with \`skippable: true\` (default false even
  for optional schemas). Call \`runner.skip("website", "User has no website")\`
  or \`glove_form_revise({ action: "skip", field: "website", reason: "User has no website" })\`.
  A non-empty reason is required. \`skipped\` resolves completion, has \`ask: false\`
  and \`skipReason\` (tool \`skip_reason\`), supplies no value, and never fires
  \`onFill\`. The builder types skippable values as possibly undefined. Outline
  summaries separate \`filled\` and \`skipped\`. Skips persist in revision history
  as \`FormEntry.skipped: { reason }\`; undo/redo restore them, retract reopens,
  fill/revise replaces them. Fact preparation never overwrites an active skip.
  Held skips retain their reason and take effect when applicable. Revisited
  steps do not re-ask skips. Do not use silence or a fake "N/A" value as a skip.
- **Skip side effects:** \`field.onSkip(ctx)\` receives normal executor context
  plus \`ctx.reason\`, supports all effects, and fires on entry into an applicable
  skipped state. Repeating a skip or changing its reason does not fire it again;
  undo/redo or applicability changes can create a new occurrence. Use
  \`ctx.idempotencyKey\` for external effects; interrupted hooks
  are finished before the next turn. Failures
  are recorded without rolling back the skip or automatically retrying.
- **Executors** — \`field.onFill\`, \`field.onSkip\`, \`step.onComplete\`, \`checkpoint.run\`,
  \`form.onComplete\` — fire on RISING EDGES only, in that order, commit-then-run,
  at-least-once with a per-occurrence \`idempotencyKey\`. They return
  \`{ patch } | { fail } | { jump } | { complete } | { terminate }\`, or an array.
  A throwing executor does NOT roll back the write; a recorded failure is not
  retried. Hooks are written down with the answers; useFormRunner finishes
  interrupted ones before the next turn (else \`runner.recover()\`).
  \`onComplete(run, { rerunOnChange: true })\` also runs when an answer changes
  while the form stays complete.
- **Tiers.** Tier 0 is one transient model-input-tail line per iteration (open step + pending
  labels + later-step previews). Tier 1 = \`glove_form_status\` (open step in
  full). Tier 2 = \`glove_form_inspect\` (any step / field / outline).
- **Tools:** \`glove_form_list\` / \`_start\` / \`_status\` / \`_inspect\` / \`_fill\` /
  \`_revise\` / \`_abandon\` from the runner, \`glove_form_history\` from the reader.
- **A blocking checkpoint** leaves the instance \`awaiting\` with writes refused
  (\`form_blocked\`) until the host calls \`runner.resolveCheckpoint\`. No timeout.
- **\`FormAdapter\`** is storage only. Invariants: entries append never replace
  (\`applyEntryCommit\` is exported), \`version\` is compare-and-set (throw
  \`FormConflictError\`), a commit is all-or-nothing, reads return snapshots.
- Instances pin \`defVersion\`; drift defaults to \`status: "stale"\` unless the
  def supplies \`migrate(old, fromVersion)\`.

### glove-memory goals — context-sensitive structured progress

Import defineGoalProgram, GoalRunner, GoalAdapter, renderGoalStatus and types
from "glove-memory/goals" (also exported at the root). InMemoryGoalAdapter is
available from "glove-memory/in-memory" and the root. Import useGoalRunner and
buildGoalRunnerTools from "glove-memory/tools" or the root.

useGoalRunner(glove, adapter, { scope: { subject, key, agent? }, actor?, source?,
  tools?: { allow?, deny? }, injectStatus?, validateChange?, onChange? }) returns
{ glove, runner, refresh }. The exact scope tuple isolates goal sets; qualify
subject with tenant/conversation/matter identity. Scope can be a thunk, stable
through each request. Tools cannot choose a different scope.

A GoalProgram is { key, goals: [{ key, title, objective, items: [{ key, label,
locked?, retired? }], locked?, retired? }] }. defineGoalProgram validates keys
and definitions. runner.start(program, reason?) creates it idempotently only
when the existing definition is identical. Definitions are persisted JSON;
restarting requires no code registry. No implicit program replacement/reset.

runner.status() returns version, goals, activeGoal and deferred follow-ups;
runner.inspect() returns the saved aggregate; runner.history() returns complete
snapshots with reasons and provenance. runner.update({ goalKey, completed?,
deferred?, declined?, reopened?, reason, ifVersion? }) works on any goal.
Done means completed; deferred/declined settle progression but done stays false.
Deferred work survives whole-program completion and retirement, and can later
be completed or declined. Reopen live items to pending. Unknown/duplicate keys
reject the entire call; repeated dispositions are no-ops.

runner.revise(fullProgram, { ifVersion, reason }) changes remaining goals,
wording, order or items. Same keys preserve progress, even after removal and
reintroduction; new obligations need new keys. A new pending item reopens a
completed goal. Omit or retire obsolete definitions; historical work is retained.
Locked definitions cannot be edited, removed, retired or unlocked. Locks do
not restrict dispositions; enforce domain policy in validateChange (pure,
called before each commit attempt; throw to reject).

GoalAdapter.get(scope) returns a detached snapshot or null. commit(scope, next,
{ ifVersion }) MUST atomically compare-and-set definitions, progress and history;
null means absent, conflicts throw GoalConflictError. Revisions and model updates
require versions. Direct host updates can omit ifVersion for bounded retries
of disjoint progress changes; same-item and definition conflicts are surfaced.
InMemoryGoalAdapter is process-local; production supplies durable storage.

Tools: glove_goal_status, glove_goal_start, glove_goal_update, glove_goal_revise,
glove_goal_history. tools allow/deny only narrows model access, not the host API.
By default, goals, forms, and context append transient user-role snapshots at the model-input
tail before each iteration, including after tools, without rewriting the system
prompt or saved history. External writes appear next iteration. refresh() runs
preparation, transition recovery, and host configuration. injectStatus:false
permits a custom renderer. Requires glove-core >=4.0.0; runnable proxies forward
addContextProvider and getRuntimeContext. Subscribers receive runtime_context
snapshots. Context providers accept text or native ContentPart[]; media is transient
and runtime_context telemetry replaces media payloads with placeholders.
glove-core >=4.4: addContextProvider(provider, { delivery, key }) with delivery
"iteration" (default, every model call, tail), "request" (once per request, frozen
before its message) or "history" (saved before the request's message when changed,
wrapped <context key="...">, text only; key required). Goals render as escaped
<goals> XML; useGoalRunner/useFormRunner/useContext accept delivery. emitEvent({ id,
source, content, whenIdle? }) delivers third-party events: mid-loop they join at the
next tool-step boundary; idle, the policy wakes the agent or defers to the next
request (notifyUserActivity marks the user present). Events render as escaped
<events><event> XML and are saved once. Turns run one at a time.
What Glove writes itself is in tags too (<conversation-summary>, <request>, <inbox>, <skill name>);
frameworkBlock(tag, body, attrs) writes the same kind of block for a host's own notes.
Message.framework_context marks runtime/inbox/event provenance without a new
provider role; Message.transient marks model-only input. These entries and skill/compaction markers do not count as real
user turns for tool-result summarization. Inbox reminders follow complete tool
results; adjacent-user merging preserves structured media. Realtime voice
refreshes silently at start and after tools; call
await realtime.refreshContext() after external changes.
onChange runs post-commit; GoalPostCommitError means state WAS persisted.
Forms-to-goals mappings, practice policy and client/matter lookup are host-owned.

Goal lifecycle: configure hooks { onEnter, onComplete, onReopen } in host code.
Each receives { transition, idempotencyKey, goal, status, scope, reason }; mounted
hooks also receive glove and may fold tools or setModel during a turn. Definitions
cannot supply hook code. Transitions are stored atomically in history revisions.
Completion/reopening precede entry; retirement is not completion. A completed
goal may include deferred/declined work, so inspect dispositions for real effects.

GoalAdapter also implements claimTransition(scope,id,{owner,leaseMs}) returning
claimed/completed/busy, settleTransition(scope,id,{owner,state,error?}) with owner
fencing, and getTransitionDispatches(scope). Receipts persist separately from
progress versions. runner.resumeHooks() replays pending effects; hookDispatches()
reads receipts. Mounted runners resume before requests/refresh. Completed effects
stay completed; expired/failed claims can retry, with the SAME idempotencyKey.
Delivery is at least once; hosts deduplicate effects. hookLeaseMs defaults to 60s.
All dispatchers for a scope use the same hooks; adding handlers later replays
unacknowledged historical transitions. A live lease blocks later effects.

Use useGoalRunner(...,{configure({glove,status}) {...}}) for an idempotent projection
of CURRENT progress onto each new runnable, independent of durable effects.
It runs after writes and before every request/refresh, even if injectStatus:false.
Async configure calls serialize; do not mutate goals or call refresh from configure.
fold is additive: guard duplicates. To remove tools or choose constructor options,
read runner.status() and build a fresh Glove for the next request using that state.

### glove-facts — shared evidence and preparation

Import FactStore, InMemoryFactAdapter, FactPreparation, and useFacts from "glove-facts". Scope is an exact subject/context tuple, qualified
by tenant and client/matter. Bind provenance in host code. useFacts registers
record_fact({ fact, urgent? }); model capture stays unverified. FactStore.record
requires source and an operationId; repeated identical operations are idempotent.
Corrections use supersedes: { id, revision }, append a revision and retain history.
Urgent facts surface at capture through onUrgent and remain available afterwards.

Preparation is enabled by supplying a dedicated built IGloveRunnable:
new FactPreparation(facts, { agent: preparationAgent }). No agent means disabled.
Requires glove-facts 0.1.0+ and glove-memory 1.2.0+ for runner integration.
The library appends submit_preparation once on the first run, preserving existing
tools and the system prompt, then runs agent.processRequest, preserving
Glove message persistence, tool traces, usage accounting and subscribers.
There is no raw ModelAdapter/custom inference path or separate enabled flag.
Use a separate preparation agent and store per fact scope, shared by goals/forms
in that scope; never use the workflow agent as its own preparation agent.
No additional user-facing conversation turn is required. Capture alone does not
fan out reconciliation. Starts, relevant commits, mounted turns, or an explicit
runner.prepare() trigger preparation; status/inspect reads do not.
Updating npm packages does not refresh installed coding-agent skills; reinstall
the skill to pick up its references/memory-and-workflows.md file.
Disabled skips automatic inference/claims/prefill without removing captured facts,
accepted links, answers or goal progress. Use runner.prepare() to reconcile now.

Pass preparation: { preparer, rule, eligible? } to either useGoalRunner or
useFormRunner; share one FactStore across both. Goal rule(goal,item) and form
rule(field,compiled) are host-owned allowlists; undefined means manual. A rule
specifies kind information/action/approval/outcome, criteria, optional evidenceKey,
authorizedActors and allowUnverified. Forms validate with the actual field schema;
goal completion proposals must be true. Actions/outcomes require host-attested
verified success for the exact evidenceKey; approval also requires an authorized
actor. Intention is not execution, and preference is not approval.

Preparation retrieves scoped candidates, infers/synthesizes, validates references,
revisions and values, then commits through the runner's authoritative state path.
Conditional eligibility settles before progression and effects; unrelated gates
and checkpoints cannot be skipped by evidence. Prepared status, runtime snapshots,
and tool replies include source-linked synthesis, gaps, urgency and conflicts.
Corrections, changed criteria and contrary values explicitly flag existing work
for review; they do not automatically replace answers or reopen completed actions.
Use ordinary revise/retract/update operations to resolve the review. A fact may
support many requirements: links reference exact revisions, never consume evidence.

Form action/outcome rules may use fulfills: ["field", "step"] only when the
verified outcome covers that field/step effect. This records an evidence receipt
instead of repeating onFill/onComplete. It never suppresses checkpoints or the
form's overall completion hook. Other hooks execute normally.

Production uses a durable FactAdapter.withScope: serialize all writes and consumer
commits across workers, detached reads, durable version + 1 saves, no rollback of
earlier saves on later failure. Do not re-enter the fact store from inference or
commit validation. Proposed claims precede the consumer CAS; accepted claims are
recovered from receipts in goal/form history. FormAdapter must preserve preparation,
claimId, fulfilledHooks, effectId, pendingHooks batches and dispatch effects.
Interrupted hooks are finished before the next turn. External effects are at least
once: deduplicate their stable idempotencyKey. InMemoryFactAdapter is process-local.

### glove-scratchpad (+ glove-sql)

\`\`\`ts
import { Database, defineResource, mountDatabase } from "glove-scratchpad";
import { z } from "zod";

const db = await Database.create({ policy: { writes: true } });
db.register(defineResource({
  name: "github_pull_requests",
  volatility: "volatile",
  schema: z.object({ number: z.number().int(), title: z.string(), state: z.string() }),
  keys: ["number"],
  select: (b) => github.listPRs({ state: b.one("state") }),   // WHERE pushes down
}));
mountDatabase(agent, { db });   // folds execute_sql + explain_sql and primes the prompt
\`\`\`

The model then discovers via \`information_schema\`, invokes by querying a table,
composes with JOINs, acts with INSERT/UPDATE/DELETE, and can stage several
writes inside BEGIN … COMMIT/ROLLBACK as a real dry run.

\`glove-sql\` standalone:

\`\`\`ts
import { MemoryBackend } from "glove-sql";
const be = await MemoryBackend.create();
await be.exec("CREATE TABLE orders (id int, total numeric, region text)");
const { rows } = await be.query("SELECT region, sum(total) FROM orders GROUP BY region");
\`\`\`

### glove-js / glove-python / glove-lisp

\`\`\`ts
import { JsSession, mountJs } from "glove-js";
import { fnsFromMcp } from "glove-scratchpad/fns/mcp";

const session = JsSession.create();
session.registerAll(await fnsFromMcp(githubConn));   // github__list_pull_requests, …
mountJs(agent, { session });                          // execute_js + discovery tools
// mountJs(agent, { session, frame: "workflow" })  → execute_js_workflow framing
\`\`\`

Same for \`PySession\`/\`mountPy\` (\`execute_python\`) and the Lisp surface
(\`execute_lisp\`). Author functions with \`defineFn\` / \`fnFromTool\` / \`fnsFromMcp\`
from \`glove-scratchpad\`. A \`__\` in a name is a namespace:
\`github__list_pull_requests\` also binds as \`github.list_pull_requests\`. Calling an
effectful function fires it immediately — there is no staging on the JS/Python
surfaces.

### glove-vfs

\`\`\`ts
import { mountFs, inMemoryFs, hostDirectory, cachedRemote, withAccess, withMeta, hasMeta, hasSearch } from "glove-vfs";
import { fsFns } from "glove-vfs/fns";
import { vfsResources } from "glove-vfs/resources";

const fs = withAccess(
  withMeta(mountFs([
    { at: "/",       fs: inMemoryFs() },
    { at: "/corpus", fs: hostDirectory("./docs", { mode: "readonly" }) },
    { at: "/memory", fs: await cachedRemote(store, { prefix: \`sessions/\${id}/\` }) },
  ]), { lexical: true }),
  { rules: [{ path: "/corpus", access: "read", note: "curated upstream" }] },
);

createWorkingEnvironment({ filesystem: fs });                              // scripts and verbs
useResourcesCurator(glove, vfsResources(fs, { schema, root: "/memory" })); // memory tools
session.registerFns(fsFns(fs));                                           // execute_js / _lisp / _python
\`\`\`

One tree, three consumers: what a script writes to \`/memory/notes/x.md\` is what
\`glove_resources_read\` reads, at that path, with no copy or export step.

\`Vfs\` is nine methods over bytes and absolute paths — \`read\`, \`write\` (creates
parents), \`rm\` (recursive), \`mkdir\`, \`exists\`, \`stat\`, \`list\`, \`files\`,
\`totalSize\`. Summaries, tags, links, provenance and search are OPTIONAL
capabilities detected with \`hasMeta(fs)\` / \`hasSearch(fs)\`, never required by the
base type. Ask the tree what it can do; never ask which tree it is.

Backends: \`inMemoryFs()\` (default), \`hostDirectory(dir, { mode })\` (copy-on-write;
nothing on the host changes until \`commit()\`), \`liveDirectory(dir)\` (written to
directly, each file replaced whole), \`cachedRemote(store, { prefix })\` (object storage, BYO \`get\`/\`put\`/\`delete\`/\`list\`, structural index kept in memory).

Layers each return a \`Vfs\` and compose outside-in — \`withAccess\` wraps \`withMeta\`
wraps \`mountFs\`, so a policy governs the metadata surface rather than being
bypassed by it. \`mountFs\` routes by longest prefix; ancestor dirs stay listable but
not writable; \`rooted: false\` when stored paths must stay absolute. \`withAccess\`
cascades last-match-wins: a listing FILTERS, a named path REFUSES, \`exists\` returns
false rather than throwing, a recursive \`rm\` reaching a fenced path is refused
whole, and \`totalSize\` reports the entire tree so hiding a subtree buys no budget.
It applies to metadata too: \`getMeta\` on an unreadable path is refused, and
searches and link lookups filter to visible paths. \`withMeta\` keeps ONE sidecar at
\`/.vfs/meta.json\`, hidden from \`files()\`/\`list()\` and excluded from \`totalSize()\`;
search is opt-in (\`embedder\` or \`lexical: true\`) and advertised only when real.
Writes never index on the hot path — drain \`findNeedingEmbedding()\` →
\`setEmbedding()\` out of band.

\`snapshot\`/\`restore\`/\`copyTree\` call \`unwrap()\` first, so they serialize what the
backend STORES rather than what the outer layer SHOWS — a snapshot exists to be
restored, so anything it omits is data the restore destroys.

\`fsFns(fs)\` emits \`fs__read\`/\`ls\`/\`stat\`/\`glob\`/\`grep\`, plus
\`write\`/\`mkdir\`/\`rm\`/\`mv\`/\`cp\` unless \`readOnly\`, plus \`meta\`/\`links_for\`/\`set_meta\`
when \`hasMeta\` and \`search\` when \`hasSearch\` — never a call the tree cannot make.
\`vfsResources(fs, { schema, root })\` SCOPES to a subtree without rewriting paths;
translation would invalidate stored link targets. \`runVfsConformance()\` from
\`glove-vfs/testing\` is the backend contract test. Zero dependencies.

### glove-working-environment

\`\`\`ts
import { createWorkingEnvironment, mountWorkingEnvironment, hostDirectory } from "glove-working-environment";
import { documents } from "glove-env-documents";

const env = await createWorkingEnvironment({ stdlib: [documents()], limits: { runTimeoutMs: 30_000 } });
await env.mount("./q3.xlsx", "/inbox/q3.xlsx");
mountWorkingEnvironment(agent, { env });
const out = await env.export("/out/**");    // [{ path, bytes }]
const snap = await env.snapshot();          // checkpoint; restore with fromSnapshot(snap)
\`\`\`

Tree: \`/inbox\` inputs, \`/scripts\` the agent's script library (+ generated .d.ts),
\`/skills\` worked recipes, \`/std\` adapter types and docs, \`/tmp\` intermediates,
\`/out\` deliverables, \`/.env\` history. Every script under \`/scripts\` MUST
default-export a function; validation happens at write time. Scripts may import
relative VFS paths and \`env:*\` modules only — no ambient network, host fs or process access.
Hosts explicitly mount external capabilities.

HTTP: mount \`fetchFiles({ allowedOrigins, secretStore, credentials })\` from
\`glove-env-fetch\`. Scripts import \`request/download/upload\` from \`env:fetch\`;
responses are VFS paths plus status/metadata. Bodies support text, JSON, VFS files,
URL-encoded forms and multipart. Native transport blocks non-public DNS/IPs;
private services need exact \`privateNetworkOrigins\` host grants. Redirects are
rechecked, HTTPS downgrades refused, and run termination aborts pending HTTP work.
Custom transports must enforce equivalent DNS/IP/TLS protection themselves.

Secrets: mount \`secret({ store, names })\` from \`glove-env-secret\`. \`env:secret\`
exposes list/has/ref without plaintext; get requires allowReveal and writes require
allowWrite. A reference is not an access grant. Host credential aliases resolve
values directly from the store. Scope stores per tenant and re-supply them on
restore: snapshots exclude keystore values and host policy. Default stores are
ephemeral. Never embed credentials in saved source, URLs or run arguments.
Read the mounted \`/std/fetch/\`, \`/std/secret/\` docs and \`/skills/http-files.md\`
and \`/skills/secret-references.md\` recipes. Call external APIs only inside the
default export, not during module validation. Adapter authors read \`ctx.signal\`
inside each binding rather than capturing it during create().

Backing the tree: \`inMemoryFs()\` (default), \`hostDirectory(dir)\` (copy-on-write
over a real directory; \`commit()\` / \`discard()\`), \`fromSnapshot(snap)\`, or
\`cachedRemote(store)\` for object storage.

Exposing a library to the model — the shape picks the route, and the wrong route
fails quietly:

| library shape | route | call style |
| --- | --- | --- |
| does I/O — reads/writes files, calls out | \`defineAdapter\` | async |
| stateful builder — \`new X()\`, chaining, terminal save | \`defineBuilder\` / \`defineBuilders\` | async |
| pure computation — no I/O, no state | \`definePureModule\` | synchronous |
| a capability, not a library — MCP server, model, HTTP API | \`defineTools\` | async |

\`definePureModule({ name, from, description, pick })\` imports the package inside
the worker and binds it directly, so calls stay synchronous. \`pick\` is the
sandbox boundary, not a convenience — never pick a string-to-code member (e.g.
\`_.template\`, which compiles with \`Function(source)\`).

\`defineTools({ name, description, fns })\` takes the same \`ToolFn\` catalog as
\`glove-scratchpad/fns\`, so \`fnsFromMcp(conn)\` mounts an MCP server as an
\`env:\` module with no adapter written. A verb puts every answer in the context
window; the same capability as a function lets a script loop and return one line.

Host options gate verbs: \`vision\` adds \`view_image\`, \`onPresent\` adds
\`present\` (deliver one file from \`/out\`, with a caption and a media type),
\`readOnlyPaths: ["/corpus"]\` fences subtrees the agent may read but never edit —
enforced at the single core mutation gateway, so verbs, \`env:fs\` and adapter
handles are all covered, while \`env.mount()\` deliberately still writes there.

\`glove-env-motion\` renders a React scene to video — \`render(scene, '/out/x.mp4',
{ durationSeconds })\` or \`still(scene, '/out/x.png', { frame })\`. Mount it WITH
\`limits: MOTION_LIMITS\`; a frame is a browser screenshot, and a render that
cannot fit \`runTimeoutMs\` is refused up front rather than timing out. Time is
replaced rather than measured, so two runs of a scene are byte-identical, and
React Native Reanimated scenes render unchanged. \`glove-motion-doctor\` reports
what a host is missing, with the fix per row.

### glove-egress (deprecated)

No longer developed; not recommended for new agents.

\`\`\`ts
import { egressFns, guardEffectFns, DEFAULT_EGRESS_POLICY, BoundaryMeter } from "glove-egress";
session.registerAll(egressFns(DEFAULT_EGRESS_POLICY));   // assert/count/choose/bucket/report
const guarded = guardEffectFns(catalog, DEFAULT_EGRESS_POLICY, onBlock);
\`\`\`

Programs must end in a bounded decision; a per-session min-entropy bit budget
caps cumulative disclosure.

### glove-classifier — structured-decision models

A classifier model does not generate text. It judges a state against typed questions:
noul (yes/no → { noul: p }), choice (label → { choice, confidence, probabilities }),
score (ordered rubric → { score, confidence, probabilities }). Adapter contract:
ClassifierAdapter.classify({ state, questions }, { signal }) → { model, answers, usage }.

import { jev, llmClassifier, cascade, noul, choice, score, gate } from "glove-classifier";
jev() / typesafe(): TypeSafe System One. Reads TYPESAFE_API_KEY, defaults to model jev-latest,
retries 408/429/5xx. Open models on the same /v1/systemone API: kev() (127.0.0.1:8009), laya()
(127.0.0.1:8000), von() (localhost:8000), rizzo() (127.0.0.1:8017) and decider() (127.0.0.1:8000). Each reads
<NAME>_BASE_URL and <NAME>_API_KEY. systemOne({ baseURL, model, apiKey? }) covers any other compatible
server. Zero-shot label scorers: huggingfaceZeroShot({ model }) (HF_TOKEN), gliclass({ baseURL }),
labelScorer({ name, score }). llmClassifier({ model }) lets any ModelAdapter answer the same questions.
cascade({ primary, fallback, threshold }) re-asks low-confidence answers. gate(answer, { act, review }) returns "act" | "review" | "escalate".

Agents:
- mountClassifier(glove, { classifier, classifiers?, presets?, sources?, prefix?, concurrency?, resultLimit? })
  folds glove_classify, glove_classify_batch, glove_classify_source (host data the agent never reads;
  only ids/labels/answers return) and glove_classify_catalog. It returns { addPreset, addSource, removePreset, removeSource, usage }.
- where: { question, choice?, min?, max? }. noul matches when p ≥ min (default 0.5), choice when the label is chosen, score when within min/max.

Code:
- REPL: session.registerAll(classifierFns(jev())) exposes classifier.classify / many / is / pick / rate.
  many({ items, questions, where }) runs a whole batch in parallel in one call.
- Working environment: classifierEnv(jev()) from "glove-classifier/env" gives import { many } from 'env:classifier'.
- Browser: withClassifier(browserAdapter, { classifier }) adds browser.judge({ sessionId, questions }).
- Foundry: from "glove-classifier/foundry": classifierPredicate({ classifier, questions, where, state })
  goes into defineTransmissionPredicate, and classifyInbound({ classifier, question, events, fallback, minConfidence })
  is used as inbound.classify.
- Approvals: from "glove-classifier/approvals": approvalReviewer({ classifier, decider?, escalateAlways?, maxRisk?,
  escalateKinds?, confidence?, timeoutMs? }) answers permission-gated tool calls for the person and escalates the rest;
  reviewedTools(tools, { reviewer, messages: () => store.getMessages(), store, onReview? }) mounts it. Errors, timeouts
  and unsure answers go to the person, and so does every call of a turn the person's own words didn't start.

### glove-terminals — screens people answer with a tap

\`\`\`ts
import { mountTerminals } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import { createTerminalHandler } from "glove-terminals/http";

const terminals = await mountTerminals(glove, {           // a built agent
  store: new FileTerminalStore({ directory: "./data/terminals" }),
  agent: "ada",
  shownAs: { name: "Ada", works_for: "Jo" },
  link: ({ token }) => \`https://go.example.com/t/\${token}\`,
});
const handle = createTerminalHandler({                    // (request: Request) => Promise<Response>
  terminals,
  access: async ({ request }) => ({ access: "full", by: { id: "jo", outside: false } }),
});
\`\`\`

- The model writes a terminal in its reply between \`<terminal>\` and \`</terminal>\`, each on a line of its own (YAML; also
  format="json" | "toml" | "xml"), or calls \`glove_terminal_open\`. text_delta never holds the description.
- A document: \`title\`, \`prompt\`, \`mode: single | multi\`, \`tabs: [{ id, label, inputs, buttons, list }]\`. Every tab and input has
  a \`label\`. Buttons: \`{ id, label, value, style, confirm, quiet, action: { tool, input }, on_tap }\`.
- One answer counts, once. It starts a turn of its own; nothing waits for it. One that runs out of time doesn't wake the agent.
- Events: \`terminal_draft\` | \`terminal_dropped\` | \`terminal_opened { id, url, draft? }\` | \`terminal_changed\`. \`glove-react\` has them as
  timeline entries of kind \`"terminal"\`. \`replyText(message, (part) => part.url)\` from glove-core puts links in saved replies.
- Draw terminals with your own components: \`const Terminal = createTerminalView({ Card, Button, Input, … })\` from
  "glove-react/terminals", then \`renderTerminal={({ entry }) => <Terminal url={entry.url} draft={entry.draft} />}\`. Parts get what
  they draw by name (\`{ button }\`: label, press, disabled; \`{ input }\`: value, set, type), plus \`terminal\` and \`tab\`; parts left
  out are plain elements. \`useTerminal({ url, draft })\` without parts; \`createTerminalClient\` / \`readTerminal(url)\` from
  "glove-terminals/client" without React.
- Only \`outside: false\` in \`by\` makes somebody the person the agent works for. An outsider's answer permits nothing.
- \`access\` returns \`full\` | \`reduced\` | \`sign_in\` (with \`signInUrl\`) | \`none\`. Node without a web framework: \`nodeListener(handle)\`
  from "glove-terminals/node". Templates: "glove-terminals/templates". Mount with \`inReplies: false\` for a speech-to-speech model.
- Options that switch things on: \`caches\`, \`templates\`, \`savedTemplates\`, \`keepSecret\`, \`files\`, \`pictures\`, \`icons\`, \`describeAction\`.

### glove-caches — tables an agent designs

\`\`\`ts
import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const caches = mountCaches(glove, { store: new FileCacheStore({ directory: "./data/caches" }), agent: "shop" });
await caches.define({
  cache: "shop", version: 1, about: "Invoices of the shop",
  tables: { invoices: { fields: {
    id: "text", customer: "text", total: "number", due: "date",
    status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
  } } },
  queries: { unpaid: { about: "Invoices still to be paid", sql: "select id, customer, total from invoices where status = 'unpaid'" } },
});
await caches.write({ cache: "shop", key: "payment-8842", write: [
  { op: "update", table: "invoices", id: "INV-204", set: { status: "paid" }, if: { status: "unpaid" } },
] });
\`\`\`

- Records stay until somebody deletes them.
- Tools: \`glove_cache_define\`, \`glove_cache_write\`, \`glove_cache_query\`. \`createCaches\` gives the same caches without an agent.
- \`define\`, \`write\` and \`query\` answer \`{ ok: true, … }\` or \`{ ok: false, problems: [{ at, problem }] }\`; a write also says
  \`reason: "condition" | "invalid"\`. All operations of a write happen or none. The same \`key\` writes once.
- Types: text, integer, number, boolean, date, timestamp, json. Operations: insert (\`row\`), update (\`id\`, \`set\`, \`if\`), upsert, delete.
- A new design has the next \`version\`; what happens to records goes in \`steps\` (rename, convert, drop).
- \`caches.watch(listener)\` hears of changes made through the same store object: which records and fields, never what they hold.

### glove-vault — secrets an agent uses without seeing them

\`\`\`ts
import { createVault, mountVault, vaultTool } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

const executor = await startExecutor({ folder: "./private/executor", keyService: true }); // a process of its own
const vault = createVault({ owner: "me", store: new FileVaultStore("./private/vault"), executor });
mountVault(glove, { access: vault, agent: { id: "helper", name: "Helper" }, ownerStarted: true });

vault.watch(async (event) => {
  if (event.type !== "release.ask") return;
  const yes = await ask(event.release);                                                  // yours; never the chat
  await vault.decide(event.release.id, yes ? { allow: "once" } : { decline: true }, { id: "me", via: "terminal" });
});
\`\`\`

- The agent writes \`{ "$vault": "vlt_8Q2F" }\`, or \`{ "$vaultText": ["Bearer ", { "$vault": "vlt_8Q2F" }] }\` in a header. The executor puts the
  value in at the last step, for the site or tool the item is saved for, and takes it out of the result.
- Tools: \`glove_vault_list\`, \`glove_vault_save\`, \`glove_http_request\`, and \`glove_vault_sign\` with \`sign: true\`.
- \`allow: "once" | "task" | "always"\`. "task" and "always" count only for work the owner started. A question is open for 3 minutes.
- Set up first: two ways in with \`createVaultKeys\` from "glove-vault/keyholder" (a key service or a device, and a recovery code).
- Own tools: \`vaultTool({ name, description, inputSchema, accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler })\`; the
  handler is a file Node loads in the executor (no bundler, no tsx). \`markTool\` for somebody else's tool. Give them to both sides.
- The owner's side over HTTP: \`createVaultHandler\` and \`createVaultClient\` from "glove-vault/http".
- Agents with a browser: a vaultTool with \`destination: "page"\` whose handler types into the page over CDP and marks the field with \`data-vault\` (handler in the package's README), plus \`cdpBrowser({ sessions, hideWhile: "[data-vault]" })\`. Cover the field in your own screenshots (Playwright \`mask\`), and turn recordings and network logs off meanwhile.
- An agent with a shell on the executor's user account can read its folder. Pass \`identity\`, or give it no shell.

### glove-image

\`\`\`ts
import {
  mountImage, InMemoryImageAssetStore, InMemoryImageLibrary,
  expandCharacters, expandScenes, styleDirective, llmEnhance,
  openrouterImages, UsageMeter,
} from "glove-image";

const meter = new UsageMeter();

await mountImage(glove, {
  adapter: openrouterImages(),            // OPENROUTER_API_KEY; google/gemini-2.5-flash-image
  assets: new InMemoryImageAssetStore(),  // BYO ImageAssetStore in production
  library: new InMemoryImageLibrary(),    // BYO ImageLibraryAdapter in production
  model: createAdapter({ provider: "openrouter", model: "openai/gpt-4o-mini", stream: false }),
  pipeline: [expandCharacters(), expandScenes(), styleDirective("gouache"), llmEnhance()],
  review: { vision: visionAdapter, rounds: 1 },   // optional: describe + self-critique
  usage: meter,                                    // optional: read spend host-side
});
\`\`\`

Folds \`glove_image_generate\`, \`_edit\`, \`_regenerate\`, \`_import\`, \`_describe\`,
\`_asset_list\`, \`_assemble\`, \`_usage\`, plus \`_character_*\` / \`_scene_*\` CRUD
(writes only when \`curate\` is true, the default).

Key facts:
- A generation NEVER sends raw text to the image model. It builds a \`PromptDraft\`
  and runs it through the \`PromptEnhancer[]\` pipeline; \`fitToModel()\` is always
  appended last and clamps the request to the adapter's declared capabilities,
  writing each degradation into the trace (surfaced as \`data.degradations\`).
- Characters/scenes are referenced by NAME in tool ARGS (\`characters: ["mira"]\`),
  never inline syntax. \`CharacterDef.appearance\` and \`SceneDef.setting\` are
  spliced VERBATIM — \`llmEnhance\` is instructed not to reword them.
- The model works in asset ids. Bytes never enter tool \`data\`; thumbnails ride
  \`renderData\`.
- Every derived asset carries a \`Recipe\` (intent, final prompt, trace, parent,
  usage) — \`glove_image_regenerate({ asset, tweak })\` replays it.
- \`glove_image_assemble\` needs the OPTIONAL \`sharp\` peer; it refuses with an
  install hint when absent.
- Cost: \`ImageUsage { requests, tokens_in, tokens_out, cost_usd? }\` per call
  (\`data.usage\`), per asset (\`Recipe.usage\`), per session (\`UsageMeter\` +
  \`glove_image_usage\`), plus an \`onUsage(source, usage)\` callback. OpenRouter
  reports real USD.
- Vision is OPT-IN via \`review\` — without it \`describe\` returns metadata only
  and generations are not critiqued.

### glove-video

\`mountVideo(agent, config)\` adds provider-neutral video generation, extension,
transformation, review, delivery, libraries, usage, and resumable-flow tools. A
\`VideoModelAdapter\` declares modes, reference roles, durations, aspect ratios,
resolutions, audio, and candidate limits; \`fitVideoToModel\` records every
provider-driven adjustment in the asset recipe.

With \`review\` configured, every generated video is an internal draft.
\`glove_video_review\` sends the stored video bytes to a separate video-capable
model and stores a score, evidence, issues, and revision prompt.
\`glove_video_deliver\` refuses any asset without a passing latest review. Multi-
shot flows checkpoint completed nodes and resume without regenerating them.

See \`/docs/video\` and the recorded run at \`/docs/video/gallery\`.

### glove-mesh

\`\`\`ts
import { mountMesh, MeshNetwork, InMemoryMeshAdapter } from "glove-mesh";

await mountMesh(planner, {
  adapter: new InMemoryMeshAdapter(new MeshNetwork()),
  identity: { id: "planner", name: "Planner", description: "Delegates to specialists." },
});
\`\`\`

Folds \`glove_mesh_send_message\`, \`_broadcast\`, \`_list_agents\`, \`_acknowledge\`.
The store must support the inbox methods; inbound messages land in the inbox and
surface on the agent's next turn.

### glove-continuum-signal

\`\`\`ts
import { agent, z, ContinuumRunner, MemoryAdapter } from "glove-continuum-signal";

export const baker = agent("pizza-baker")
  .input(z.object({ orderId: z.string() }))
  .triggered()            // or .concurrent() for a warm, long-lived subprocess
  .timeout(60_000)
  .retries(2)
  .every("5m").withInput({ orderId: "tick" })
  .factory(async (ctx) => buildGlove(ctx));

const runner = new ContinuumRunner({ adapter: new MemoryAdapter() });
runner.registerAgent(baker, import.meta.url);
await runner.start();
\`\`\`

### glove-mcp

\`\`\`ts
import { mountMcp } from "glove-mcp";

await mountMcp(runnable, {
  adapter: myAdapter,   // getActive / activate / deactivate / getAccessToken
  entries: [{ id: "notion", name: "Notion", description: "…", url: "https://mcp.notion.com/mcp", tags: ["docs"] }],
  clientInfo: { name: "my-app", version: "1.0.0" },
});
\`\`\`

The only auth seam is \`McpAdapter.getAccessToken(id)\`. For the spec OAuth flow,
\`glove-mcp/oauth\` has \`McpOAuthProvider\` for the MCP SDK's \`auth()\` and reference stores. A
\`discovermcp\` subagent lets the model activate servers mid-conversation.

## 9. Voice

Cascade (\`glove-voice\`):

\`\`\`ts
import { createElevenLabsAdapters } from "glove-voice";
import { useGloveVoice } from "glove-react/voice";

const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken: () => fetch("/api/voice/stt-token").then(r => r.json()).then(d => d.token),
  getTTSToken: () => fetch("/api/voice/tts-token").then(r => r.json()).then(d => d.token),
  voiceId: "JBFqnCBsd6RMkjVDRZzb",
});

const voice = useGloveVoice({ runnable, voice: { stt, createTTS } });
// voice.mode: "idle" | "listening" | "thinking" | "speaking"
\`\`\`

Three turn modes: VAD (hands-free with barge-in), Manual (push-to-talk) and STT
(the STT provider ends turns, e.g. Scribe v3 Live with commitStrategy
"turn_prediction"; the VAD only gates audio and handles barge-in). In VAD and STT
modes mic audio is speech-gated — it only reaches the STT provider once the VAD
confirms speech, so noise between utterances is not sent for transcription.
Tokens are minted
server-side; API keys never reach the browser.

\`ElevenLabsSTTAdapter\` defaults to Scribe v3 Live (\`scribe_v3_live\`): options
include \`commitStrategy\` ("manual" | "vad" | "turn_prediction"), \`diarize\`
(GloveVoice then tells the agent who said what: \`[Speaker A] ...\` lines from the
second speaker on, with \`voice.speakers\`, \`voice.dominantSpeaker()\` and
\`voice.nameSpeaker()\`), \`multilangMode\` and \`keyterms\`. Custom engines
that commit turns themselves use a \`TurnDetectorAdapter\`
(\`HeuristicTurnDetector\`, \`RemoteTurnDetector\` + \`LiveKitEouScorer\`, or
\`ProviderTurnDetector\`, which adds Scribe's turn probability while commits stay
manual); GloveVoice uses \`turnMode: "stt"\` instead. Batch transcription of
recordings: \`transcribeWithElevenLabs\` from \`glove-voice/server\`.

React Native / Expo: \`withNativeAudio({ stt, createTTS, vad })\` from
\`glove-voice-native\`, with \`SileroVADNativeAdapter\` for on-device VAD.

Compatibility speech-to-speech runtime (\`glove-voice-s2s\`): existing avatar,
LiveKit and Foundry voiceCall integrations use this package. For new realtime
agents, including voice-only agents, use \`glove-realtime\` below. These are
independent runtimes; same-named adapters are not interchangeable.

\`\`\`ts
import { RealtimeAgent, createS2SAdapter, s2sDrivenModel } from "glove-voice-s2s";

const rt = new RealtimeAgent({ agent, adapter: createS2SAdapter({ provider: "openai" }) });
await rt.start();
rt.inject("the lookup finished", { respond: true });   // push an async result into the call
\`\`\`

Adapters declare \`mode: "device" | "transport"\`. Device owns the mic and plays
the reply (browser only); transport moves PCM only (the mode a server room
needs). On the voice path the provider owns the loop, so: \`requiresPermission\`
is NOT enforced, \`pushAndWait\` tools throw (exclude both via \`excludeTools\`), and
tool calls/transcripts are not persisted — use \`RealtimeAgent\` events
(\`user_said\`, \`agent_said\`, \`tool_started\`, \`tool_finished\`).

GPT-Live (glove-voice-s2s >=0.4.0): select provider "openai-live" in
createS2SAdapter or s2sDrivenModel, with model "gpt-live-1.2" and backendModel
"gpt-6-luna" by default. OPENAI_API_KEY is server-only. The voice model uses
Responses delegation for the same Glove tools; it does not run Foundry's durable
lifecycle. Delegate durable work through a Foundry client tool. Browser WebRTC is
not implemented.

Client delegation: the agent's own loop does the thinking. s2sDrivenModel({
provider: "openai-live", delegation: "client", textModel: createAdapter({ ... }) }).
Each request GPT-Live hands over runs an ordinary turn on textModel (tools,
guards, approvals, memory, store, subscribers) and the reply is told to the
caller. host and transcript (saving both sides to the store, where the model
reads the request) are on in this mode; add lines with rt.save(messages), not
the store. GPT-Live is told what the agent can do from the first line of each
tool description, plus subagents, Foundry delegates and skills by name; goals,
forms, facts and memory work, and learn an answer once it is handed over.
One turn at a time, later requests share the next. rt.stop() leaves a
running turn to finish: await rt.settled(), or rt.cancelDelegations(). Put tools
that wait for an approval or pushAndWait in excludeTools unless somebody on the
call can answer. Events: delegation_started(ids), delegation_finished({ ids,
reply?, error? }).

Live leaves jobs to its host. new RealtimeAgent({ agent, host: true }) does them
(Foundry's voiceCall by default): agent_speech_started/stopped from a playback
clock, resumeOutput() after an interruption, whole user_said/agent_said turns
from the fragments, and silence while no audio comes (Gemini Live too, which
closes after 120 s without audio). Leave it off when your host calls
notifyPlaybackState(speaking) and resumeOutput() itself; without either, the
caller hears nothing after the first interrupt(). rt.on("transcript", fragment
=> ...) always gives { role, delta, startMs, endMs }. No Realtime VAD, audio
commits, or response.cancel. Await
rt.stop() for cumulative usage { seconds, final }; failed finalization rejects.
See /docs/realtime-voice#gpt-live for configuration and compatibility limits.

Avatars: \`attachAvatar(rt, avatar)\` with \`TavusEchoAdapter\` or
\`AnamPassthroughAdapter\` (\`glove-voice-avatar\`). LiveKit: \`LiveKitTransport\` +
\`attachRealtime(rt, transport)\` (\`glove-voice-livekit\`); with a LiveKit avatar,
set \`publishAgentAudio: false\` and \`{ agentAudio: false }\` so the voice is not
published twice.

Realtime multimodal agents (\`glove-realtime\`): the adapter owns the provider's
half (tool registration, synthetic prompts, compaction, modalities) and
\`RealtimeSession\` owns Glove's half. Tool calls run through the Executor,
\`requiresPermission\` is enforced (\`permissions\`: "display" | "deny" | "allow" |
function; "deny" by default in serverMode), turns and tool call/result pairs are
written to the store, fresh sessions are seeded from it, runtime context and the
inbox are injected, and session subscribers get the usual SubscriberEvents.
Providers: "openai" (audio/text/image in; compacts in place), "gemini"
(audio/text/image/video in; resumption handles, goAway, reconnect to change
tools), "openai-live" (audio/text input, audio output, provider-managed context), "elevenlabs"
(ElevenLabs Realtime, eleven_realtime_v1_mini / _max: OpenAI's Realtime protocol, audio/text in,
audio out, 24 kHz; the API key mints a client secret per session; sessions end after
maxDurationSeconds, default 600, and reconnect from the store; item editing is off unless
conversationEditing is set). Goals and forms
register per-turn preparation with \`addTurnPreparer\`; the session runs
\`agent.prepareTurn()\` before opening and at each user turn, and forwards its
events to the agent's own subscribers via \`notifySubscribers\`. Context
follows each provider's delivery ("request" read per user turn, "history"
saved to the store when it changes). The session holds the agent's turn queue
(\`holdTurns\`), so \`emitEvent\` events (Foundry delegation updates) join the
call at the next turn, tool result or pause instead of waking the text model.

\`\`\`ts
import { RealtimeSession, realtimeModel } from "glove-realtime";
// agent built with model: realtimeModel({ provider: "gemini" })
const session = new RealtimeSession({ agent, compaction: { contextLimit: 24_000 } });
session.on("audio", (pcm, format) => play(pcm, format.sampleRate));
await session.start();
session.sendAudio(pcm);
session.sendVideoFrame(jpeg);
\`\`\`
See /docs/realtime.

GPT-Live host integration (server only; OPENAI_API_KEY stays on the server):
- Feed continuous paced mono PCM including silence at the configured 16/24 kHz.
- Supply host input boundaries with await session.notifyUserSpeech(true/false).
  These prepare request/history context; they neither pause PCM nor commit audio.
- Notify actual audible playback with session.notifyPlayback(speaking). Output
  PCM includes silence: do not equate every output packet with speaking. Do not
  infer turn boundaries from timestamped transcript fragments.
- session.on("transcript", ({ role, text, startMs, endMs }) => ...) preserves
  overlapping captions. await session.say(text) prepares context and sends a
  Responses backend user message, mirrored silently to the voice frontend;
  backend continuation waits for outstanding tool results.
- await session.stop() waits for final usage and rejects failed finalization.
  session.resumeOutput() resumes manually muted output.

Goals drive the conversation, not just a fixed sequence of business tools.
For sales discovery, define goals to understand workflow/volume/pain points,
recommend a fit using product tools, address objections, and agree on a next
step (including a refusal). Mount useGoalRunner with delivery: "history" and
let the model use glove_goal_status/update to record supported progress with
version checks. No processRequest wrapper or custom goal prompt is needed.

\`\`\`ts
import { useGoalRunner, InMemoryGoalAdapter } from "glove-memory";
// agent is built with realtimeModel({ provider: "openai-live", model: "gpt-live-1.2" }).
const { runner } = useGoalRunner(agent, new InMemoryGoalAdapter(), {
  scope: { subject: "demo-prospect", key: "sales-discovery" },
  delivery: "history",
  tools: { allow: ["status", "update", "history"] },
});
await runner.start(salesProgram);
const call = new RealtimeSession({ agent });
await call.start();
call.respond("Introduce yourself and ask the first discovery question.");
await agent.emitEvent({ id: "pilot-offer:1", source: "product-catalog",
  content: "Growth now costs 39 USD per month instead of 49 USD." });
// Host streams audio, reports speech/playback, then awaits call.stop().
\`\`\`

History-delivered goals are saved once per changed snapshot at a user boundary;
in-turn progress comes from tool results. Spontaneous events enter silently at a
user/tool boundary or request speech at a quiet pause, and are saved once per
event ID. Delivery to a provider does not guarantee a particular spoken response.
GPT-Live appends reach its voice context; backend goal tools read authoritative
Glove state. Appends are non-atomic and do not remove prior provider context.

Runnable source: packages/glove-realtime/examples/live-goals (README, agent.ts,
server.ts, client.js, capture.js, smoke.ts). From the repo with dependencies built
and OPENAI_API_KEY in ignored .env.local: pnpm --filter glove-realtime demo:live.
The browser example initiates a fictional sales call; it does not dial a phone.
pnpm --filter glove-realtime test:live is an opt-in paid real-provider test of
initiation, goal tools, product tools, spontaneous offers, history/deduplication,
fresh-session recall and final usage. It uses typed replies plus continuous PCM
silence and checks generated voice output; microphone recognition is a separate
manual check. MemoryStore and InMemoryGoalAdapter survive provider reconnects
only while retained in the process; use durable adapters for process restarts.

## 10. Gotchas

- Tool \`description\` is the interface the model sees — write it for the model,
  not for a teammate.
- \`do()\` returns \`{ status, data, message?, renderData? }\`; only \`data\` (and
  \`message\` on errors) reaches the model. A raw object or string is not wrapped
  (only glove-react's \`defineTool\` wraps), so the model would see nothing.
- What \`data\` holds costs context on every later turn. Return small,
  structured data; put bulk in \`renderData\`, the display payload or a file.
- \`MemoryStore\` is in-process and disappears on restart. Implement
  \`StoreAdapter\` for durable sessions.
- \`pushAndWait\` suspends the tool. It needs a client that can resolve the slot
  — it throws on the S2S voice path.
- Mesh requires a store with inbox support.
- Prefer one \`execute_sql\` / \`execute_js\` surface over dozens of folded tools
  once a catalog gets large — it measurably improves accuracy and cost.

## 11. Where to read more

- Docs overview: ${SITE_URL}/docs
- First principles: ${SITE_URL}/docs/first-principles
- Primitives map: ${SITE_URL}/docs/primitives
- Build it up, step by step: ${SITE_URL}/docs/build/loop
- Harness blueprints: ${SITE_URL}/docs/harnesses
- Deploy on Kuiper: ${SITE_URL}/foundry/docs/kuiper
- Quickstart: ${SITE_URL}/docs/getting-started
- All packages: ${SITE_URL}/docs/packages
- Core API: ${SITE_URL}/docs/core
- Machine index: ${SITE_URL}/llms.txt
`;

export const LLMS_FULL = `${CORE_LLMS_FULL.replace("${PRIMITIVES}", primitivesMarkdown())}\n\n${FOUNDRY_LLMS_FULL}`;
