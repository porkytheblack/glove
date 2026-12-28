import type { Metadata } from "next";

// Single source of truth for the blog index.
//
// Each post is an ordinary page under app/blog/<slug>/page.tsx — same shape
// as the docs pages — and registers its metadata here so the index, the
// nav and any future feed all read from one list.

export interface BlogPost {
  slug: string;
  title: string;
  /**
   * A command or identifier inside the title, shown in code type on the post
   * and the index. The title itself stays plain text for metadata and cards.
   */
  titleCode?: string;
  /** One-line summary — used on the index card and as the page description. */
  summary: string;
  /** ISO date. Sorted newest-first for display. */
  date: string;
  /** Rough read time in minutes. */
  readingTime: number;
  tags: string[];
}

export const posts: BlogPost[] = [
  {
    slug: "agents-from-a-file",
    title: "Most of an agent is description, so write it as one",
    summary:
      "Who an agent is, what it may use, when it acts and who helps it: very little of that is logic. A factory is that part as a YAML file, with the fields of defineAgent, for one agent or for several that work together.",
    date: "2026-12-28",
    readingTime: 4,
    tags: ["glove-foundry", "factories", "design"],
  },
  {
    slug: "a-vault-for-agents",
    title: "An agent can use your password without ever seeing it",
    summary:
      "A key that is pasted into a chat ends up in the database, in the logs and in every request to the model. With a vault, the agent writes a reference, the person says yes, and a separate process puts the value in for the one site it is for. What that protects, and what it doesn't.",
    date: "2026-12-28",
    readingTime: 6,
    tags: ["glove-vault", "security", "foundry", "design"],
  },
  {
    slug: "terminals-and-caches",
    title: "Agents that ask with a tap, and keep their own records",
    summary:
      "An agent asks on Monday which bus you want, and you answer on Wednesday, from a link in a chat app. Terminals are screens an agent writes as plain data and people answer with a tap. Caches are tables it designs for records that last. A tap can change a record while no agent runs.",
    date: "2026-12-28",
    readingTime: 6,
    tags: ["glove-terminals", "glove-caches", "foundry", "design"],
  },
  {
    slug: "the-last-thing-an-agent-does",
    title: "The last thing an agent does",
    summary:
      "Hanging up a call, handing off to a person, shutting itself down: some actions only make sense once the agent has stopped, and a tool call happens in the middle of its work. Deferred tools let the agent decide during the turn and act after its reply, in text, voice and realtime.",
    date: "2026-12-09",
    readingTime: 10,
    tags: ["glove-core", "voice", "realtime", "design"],
  },
  {
    slug: "agent-lifecycles",
    title: "Agent lifecycles: the right model and tools for each stage",
    summary:
      "Users move from onboarding to setup to everyday use to power use, on Free, Pro, Max or Ultra plans, and each stage needs a different agent. We built that around Glove with goals and rebuilds. Now Glove chooses the model, the compaction limits and the tools before every model request.",
    date: "2026-12-02",
    readingTime: 5,
    tags: ["glove-core", "foundry", "design"],
  },
  {
    slug: "always-on-agents-rebuilt",
    title: "Four always-on agents, rebuilt",
    summary:
      "Grok Bot, Claude Duet, OpenAI Dots and Meta Muse arrived within a few months of each other. We rebuilt each one from Foundry primitives and deployed it on Kuiper. They share almost every part, and the first one taught us that agents are data.",
    date: "2026-10-24",
    readingTime: 7,
    tags: ["foundry", "kuiper", "examples"],
  },
  {
    slug: "every-harness-is-the-same-seven-parts",
    title: "Every agent harness is the same seven parts",
    summary:
      "A coding agent, a personal assistant and a support desk are the same seven parts in different proportions: loop, tools, context, state, workspace, surface and team. Foundry adds what a system needs, Kuiper what production needs.",
    date: "2026-10-24",
    readingTime: 7,
    tags: ["first-principles", "architecture", "foundry", "kuiper"],
  },
  {
    slug: "before-you-build-it",
    title: "Before you build it",
    summary:
      "Fourteen things teams and coding agents keep hand-building on top of Glove, from reminder queues and approval tables to Playwright wrappers and prompt rebuilds, and the primitive that already does each one.",
    date: "2026-10-24",
    readingTime: 7,
    tags: ["primitives", "foundry", "guide"],
  },
  {
    slug: "from-foundry-dev-to-production",
    title: "From glove foundry dev to production",
    titleCode: "glove foundry dev",
    summary:
      "Take the minimal Foundry starter to production on Kuiper: state on a persistent disk, a bearer-token authorizer, models through Kuiper's gateway, and the agent's runs in the dashboard. No Dockerfile.",
    date: "2026-10-24",
    readingTime: 5,
    tags: ["foundry", "kuiper", "deploy", "guide"],
  },
  {
    slug: "classifier-models",
    title: "Classifier models in Glove: decide what matters without reading it",
    summary:
      "glove-classifier brings System One models like TypeSafe's Jev to agents, REPLs, working environments, browsers and Foundry. Measured on a labelled inbox: 85% less agent context, higher accuracy, and customer data kept out of the agent.",
    date: "2026-09-25",
    readingTime: 6,
    tags: ["glove-classifier", "context", "privacy", "egress", "foundry", "benchmark"],
  },
  {
    slug: "agents-with-browsers-and-sandboxes",
    title: "Agents with browsers, sandboxes, and one managed daemon",
    summary: "How glove-execution extends the Glove family through capability mounts, and how Foundry hosts jobs and resource adapters on one Station.",
    date: "2026-09-23",
    readingTime: 4,
    tags: ["glove-execution", "foundry", "browsers", "sandboxes", "architecture"],
  },
  {
    slug: "conversations-that-keep-their-purpose",
    title: "Conversations that keep their purpose",
    summary:
      "Goals, forms, and shared facts help conversational agents keep their objectives while people interrupt, answer early, and change their minds.",
    date: "2026-09-11",
    readingTime: 4,
    tags: ["memory", "goals", "forms", "realtime"],
  },
  {
    slug: "fresh-context-in-the-agent-loop",
    title: "Fresh context belongs inside the agent loop",
    summary:
      "How reusable context providers inject current application state before each model iteration, and why moving memory out of system prompts matters for caching.",
    date: "2026-09-11",
    readingTime: 4,
    tags: ["core", "context", "architecture"],
  },
  {
    slug: "building-video-workflows-with-glove",
    title: "Building video workflows with Glove",
    summary:
      "Use glove-video for reusable creative direction, resumable shot flows, actual-video review, and gated delivery.",
    date: "2026-09-11",
    readingTime: 4,
    tags: ["video", "glove-video", "workflows"],
  },
  {
    slug: "introducing-glove-foundry",
    title: "The workflow is no longer the product",
    summary:
      "Introducing Glove Foundry: a file-routed, Effect-native application framework where agent systems are assembled from definitions and live instance data—and the work can be imagined at runtime.",
    date: "2026-08-29",
    readingTime: 6,
    tags: ["foundry", "release", "agents", "architecture"],
  },
  {
    slug: "silent-failures",
    title: "Every failure in this one was silent",
    summary:
      "Building video rendering for agents — plus a fourth way to expose a capability, a verb for handing work over, and directories an agent may read but never edit. Six bugs that reported success, and what each one changed about the design.",
    date: "2026-08-07",
    readingTime: 10,
    tags: ["working-environment", "motion", "video", "engineering"],
  },
  {
    slug: "glove-from-a-to-z",
    title: "Glove from A to Z: Building agents from scratch",
    summary:
      "Start with a loop that calls a function, then add one piece at a time — only when something breaks. Every primitive in the framework, in the order it earns its place.",
    date: "2026-08-07",
    readingTime: 24,
    tags: ["guide", "code-execution", "memory", "realtime", "images"],
  },
  {
    slug: "shipping-forms",
    title: "Shipping forms",
    summary:
      "A collection primitive for conversations — the decisions behind it, and the five defects a fifty-cent agentic eval found that reading the code had not.",
    date: "2026-08-07",
    readingTime: 10,
    tags: ["memory", "forms", "evals", "design"],
  },
  {
    slug: "building-the-voice-stack",
    title: "Building the voice stack: what only live calls told us",
    summary:
      "Five examples, three avatar providers, and a run of bugs that every test suite passed through. Notes on the decisions that held and the ones the wire corrected.",
    date: "2026-08-07",
    readingTime: 9,
    tags: ["voice", "avatars", "livekit", "field-notes"],
  },
  {
    slug: "a-product-is-a-character",
    title: "A product is a character too",
    summary:
      "What it takes to shoot the same model, carrying the same bag, in five places — and why agentic image generation is a workflow problem rather than a tool problem.",
    date: "2026-08-07",
    readingTime: 5,
    tags: ["images", "glove-image", "workflow"],
  },
  {
    slug: "eight-new-packages",
    title: "Nine new packages",
    summary:
      "Realtime voice and avatars, agentic image generation, a working environment that can look at what it made, and memory that knows what to withhold.",
    date: "2026-08-07",
    readingTime: 6,
    tags: ["release", "voice", "images", "working-environment", "memory"],
  },
];

export const sortedPosts = [...posts].sort((a, b) => b.date.localeCompare(a.date));

export function getPost(slug: string): BlogPost | undefined {
  return posts.find((p) => p.slug === slug);
}

/**
 * Page metadata for a post, including the social card.
 *
 * The root layout sets `openGraph.title` / `twitter.title` to "Glove", and
 * those do NOT inherit the page's `title` — so a post shared to X, Slack or
 * LinkedIn would render a card headed "Glove" with no hint of what the link
 * actually is. Setting them per post is the fix, and it lives here so every
 * future post gets it by construction rather than by remembering.
 *
 * Each post has its own card image, public/og/blog/<slug>.jpg, drawn from its
 * title by scripts/og/render.mjs. Run that script when you add a post.
 */
export function postMetadata(post: BlogPost): Metadata {
  const url = `/blog/${post.slug}`;

  return {
    title: post.title,
    description: post.summary,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      siteName: "Glove",
      title: post.title,
      description: post.summary,
      url,
      publishedTime: post.date,
      tags: post.tags,
      images: [
        {
          url: `/og/blog/${post.slug}.jpg`,
          width: 1200,
          height: 630,
          alt: post.title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.summary,
      images: [`/og/blog/${post.slug}.jpg`],
    },
  };
}

export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
