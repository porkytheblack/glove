// Single source of truth for the Foundry handbook. The sidebar, breadcrumb,
// pager, docs search, sitemap and /foundry/llms.txt all derive from this list,
// so adding a page only touches this file.

export interface FoundryNavItem {
  label: string;
  href: string;
  summary: string;
  badge?: "new";
}
export interface FoundryNavSection {
  title: string;
  items: FoundryNavItem[];
}

export const foundrySections: FoundryNavSection[] = [
  {
    title: "Start",
    items: [
      {
        label: "Overview",
        href: "/foundry/docs",
        summary: "What Foundry gives you out of the box, when to use it instead of plain Glove, and the definition → instance → run model.",
      },
      {
        label: "Agents are data",
        href: "/foundry/docs/agents-are-data",
        summary: "A definition is everything a kind of agent could be; each agent, its name, job, apps and teammates are instance data. What goes where, and the mistakes that come from one definition per agent.",
      },
      {
        label: "Install & CLI",
        href: "/foundry/docs/getting-started",
        summary: "The setup wizard, both starter templates, every CLI command and flag, and your first run in the inspector.",
      },
      {
        label: "Tutorial: first agent system",
        href: "/foundry/docs/tutorial",
        summary: "Build a support agent step by step: a tool, an installed app, instances, conversations, a schedule, an approval, and an OpenAI SDK client.",
      },
      {
        label: "Project structure",
        href: "/foundry/docs/project-structure",
        summary: "Every file convention, how filenames become ids, foundry.application.ts vs foundry.config.ts, generated route types and the ESLint preset.",
      },
    ],
  },
  {
    title: "Build agents",
    items: [
      {
        label: "Definitions & instances",
        href: "/foundry/docs/definitions-and-instances",
        summary: "What belongs in code, what belongs in data, how instances are created, updated and reconstructed, and where string ids are correct.",
      },
      {
        label: "defineAgent & assembly",
        href: "/foundry/docs/composition",
        badge: "new",
        summary: "Every defineAgent field, the value-or-resolver rule, the assembly context, and configure/build/run lifecycle hooks.",
      },
      {
        label: "Factories",
        href: "/foundry/docs/factories",
        badge: "new",
        summary: "Agents written in YAML, with the fields of defineAgent: one factory.yaml for one agent or several, with their tools, apps, playbooks, schedules, workers and stages.",
      },
      {
        label: "Build a factory",
        href: "/foundry/docs/factories/tutorial",
        badge: "new",
        summary: "From an empty folder to two agents in YAML, one step at a time: a tool, an app, an event, a second agent, a schedule, and an onboarding stage with goals.",
      },
      {
        label: "Factory format",
        href: "/foundry/docs/factories/spec",
        badge: "new",
        summary: "Every field of a factory.yaml, what it holds and what it means, with examples.",
      },
      {
        label: "Tools, MCP & memory",
        href: "/foundry/docs/capabilities",
        badge: "new",
        summary: "Always-on tools vs installable shared tools, MCP servers over HTTP or stdio, memory profiles, layers, subscribers, and typed calls.",
      },
      {
        label: "Goals, facts & forms",
        href: "/foundry/docs/guidance",
        summary: "Guided conversations, durable evidence and answers, native preparation, and live context providers.",
      },
    ],
  },
  {
    title: "Design your system",
    items: [
      {
        label: "Layered agents",
        href: "/foundry/docs/layered-agents",
        summary: "Split an assistant by speed, context and duration: an interactor that talks and remembers, workers that do the work, delegates that hand off and hear back.",
      },
      {
        label: "Durable subagents",
        href: "/foundry/docs/durable-subagents",
        summary: "Persistent workers owned by each parent instance: definitions, slots, provisioning, inheritance, memory/app permissions, messaging, delegation, delivery policies and data lifecycle.",
      },
      {
        label: "Durable subagents: worked example",
        href: "/foundry/docs/durable-subagents/realtime-example",
        summary: "A runnable realtime front with a long-running durable researcher: explicit inheritance, restricted apps, direct messages, task delegation, delivery policies and restart verification.",
      },
      {
        label: "Voice agents",
        href: "/foundry/docs/voice",
        summary: "Run an agent as a live call with voiceCall: rooms, the tools a call may use, and delegation results spoken at the next pause.",
      },
      {
        label: "Multi-agent systems",
        href: "/foundry/docs/multi-agent",
        badge: "new",
        summary: "Every way agents work together: delegates, durable subagents, subagents, typed calls, spawn, the mesh Foundry hosts, client fan-out and coordination through shared work.",
      },
      {
        label: "Multiplayer instances",
        href: "/foundry/docs/multiplayer",
        badge: "new",
        summary: "Agents acting among other people: child instances with fixed read/write grants that report instead of escalating, who each tool call is for, redaction, mesh link policy and the tool call ledger.",
      },
    ],
  },
  {
    title: "Rebuilds",
    items: [
      {
        label: "Rebuilds",
        href: "/foundry/docs/rebuilds",
        summary: "Grok Bot, Claude Duet, OpenAI Dots and Meta Muse rebuilt from Foundry primitives and deployed on Kuiper: how the four shapes compare and what they share.",
      },
      {
        label: "Grok Bot",
        href: "/foundry/docs/rebuilds/grok-bot",
        summary: "One bot definition and every bot as data: sibling bots each started by their own requests, bots that name themselves from their job, Gmail and Linear connected as Foundry apps with the person's accounts and read in code, routines on a schedule or on new mail, group chats with no host, handoffs over the mesh, one shared computer and skills.",
      },
      {
        label: "Claude Duet",
        href: "/foundry/docs/rebuilds/claude-duet",
        summary: "A proactive partner in one thread: connected Gmail and Calendar read in code, new mail as it lands, a morning brief and quiet check-ins on schedules, approvals before it sends, pays, signs or deletes, a guard on everything outbound, voice, and its own computer.",
      },
      {
        label: "OpenAI Dots",
        href: "/foundry/docs/rebuilds/openai-dots",
        summary: "A dot you name, holding your ongoing responsibilities: a connected mailbox, read-only proactive research, Custom Rules (allow, ask, block) and an auto-review before every action, its own computer, the app, Slack and calls, and specialist dots as instances.",
      },
      {
        label: "Meta Muse",
        href: "/foundry/docs/rebuilds/meta-muse",
        summary: "A personal agent in the app and on WhatsApp: connected apps at the access the person chooses, its own computer behind a separate Sentinel, logins it never sees, one-time cards, approvals, long work, forgetting, and a log of what it did and plans.",
      },
    ],
  },
  {
    title: "Connect & automate",
    items: [
      {
        label: "Apps & transmissions",
        href: "/foundry/docs/applications",
        summary: "Installable capability bundles, inbound and outbound transports, accounts, routes, connections, and the credential boundary.",
      },
      {
        label: "Playbooks, schedules & sleep",
        href: "/foundry/docs/automation",
        summary: "Event-driven playbooks, subscriptions that provision agents, cron and interval schedules, sleep, spawn and the built-in agent tools.",
      },
      {
        label: "Terminals & caches",
        href: "/foundry/docs/terminals",
        badge: "new",
        summary: "Screens an agent opens and people answer when they like, by link or in your app, and tables it designs for records that last. Playbooks that write records without a model, answers that wake the right conversation, and chains that keep what came from outside apart.",
      },
      {
        label: "Vault",
        href: "/foundry/docs/vault",
        badge: "new",
        summary: "Let an agent use a person's saved logins and keys without seeing them: set-up, the owner's screen, what a standing yes covers, prompts answered after the run has ended, tools of your own, and the log.",
      },
    ],
  },
  {
    title: "Give agents a world",
    items: [
      {
        label: "Conversations & shared work",
        href: "/foundry/docs/conversations",
        summary: "Many conversations per instance, transcripts, workspace entries, the shared inbox, tasks, and scoped environment values.",
      },
      {
        label: "Working environments",
        href: "/foundry/docs/working-environments",
        summary: "Mount a VFS, a REPL, programmatic tool calling, skills, and document or media adapters for artifact-producing agents.",
      },
      {
        label: "Browser & sandbox agent",
        href: "/foundry/docs/browser-and-sandbox",
        summary: "A runnable personal agent with mounted browser scripts, persistent code sandboxes and managed servers on one Station.",
      },
    ],
  },
  {
    title: "Operate",
    items: [
      {
        label: "Client & HTTP API",
        href: "/foundry/docs/runtime",
        summary: "The typed client, every native /api endpoint, the /v1/runs automation API, live event streams and health checks.",
      },
      {
        label: "OpenAI-compatible API",
        href: "/foundry/docs/openai-compatible",
        summary: "Point any OpenAI SDK at Foundry: /v1/chat/completions and /v1/responses backed by durable instances and conversations.",
      },
      {
        label: "Approvals & steering",
        href: "/foundry/docs/approvals",
        badge: "new",
        summary: "Human-in-the-loop: permission-gated tools become stored approvals with their own link; a late decision resumes the run. Redirect active work with interrupt-and-restart steering.",
      },
      {
        label: "Inspector & WebChat",
        href: "/foundry/docs/observability",
        summary: "The built-in inspector, WebChat, runs opened like DevTools (Network, Console, Context), keyboard shortcuts, the event envelope, and custom subscribers.",
      },
      {
        label: "Durability",
        href: "/foundry/docs/durability",
        summary: "What Foundry guarantees when a process dies, the journal-first and at-least-once model, what to make idempotent, and how to back it with PostgreSQL, Redis, MongoDB or DynamoDB.",
      },
      {
        label: "Persistence",
        href: "/foundry/docs/persistence",
        summary: "The four things to persist separately — runtime data, transcripts, memory and the VFS — on PostgreSQL or another database, or on files for one host.",
      },
      {
        label: "Next.js integration",
        href: "/foundry/docs/nextjs",
        summary: "Add Foundry to an existing Next.js app: the generated layout, the typed client, route handlers and FOUNDRY_URL.",
      },
      {
        label: "Deploy on Kuiper",
        href: "/foundry/docs/kuiper",
        summary: "Deploy a Foundry folder with no Dockerfile: the /data disk, secrets, the model gateway, browsers, sandboxes, email, and the agent's runs in the Kuiper dashboard.",
      },
      {
        label: "Deploy & security",
        href: "/foundry/docs/deploy",
        summary: "Production checklist, request authorization, health checks, the managed execution daemon and scaling by role.",
      },
    ],
  },
  {
    title: "Reference",
    items: [
      {
        label: "API reference",
        href: "/foundry/docs/reference",
        summary: "Every export of glove-foundry and its subpaths, the built-in agent tools, HTTP endpoints, CLI flags and config keys in one place.",
      },
      {
        label: "FAQ & troubleshooting",
        href: "/foundry/docs/faq",
        summary: "Why a tool is missing, why state reset, why the server refuses to bind, and other questions people ask in their first week.",
      },
    ],
  },
];

export const foundryOrder = foundrySections.flatMap((section) =>
  section.items.map((item) => ({ ...item, section: section.title })),
);
