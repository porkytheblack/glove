// The social cards: one for the site, one per section, one per blog post.
//
// Each card is a real page (/og-card?id=…) drawn with the landing page's
// shaders, and scripts/og/render.mjs photographs it into public/. The images
// are committed, so nothing is rendered at request time. Run the script when
// a post is added or a card's words change.

import { posts, formatDate } from "@/lib/blog";

export type OgBackdrop = "corners" | "wave" | "blob" | "ripple";

export interface OgCard {
  /** Also the file: public/og/<id>.jpg ("home" is public/og.jpg). */
  id: string;
  /** The name beside the mark. Defaults to "Glove". */
  brand?: string;
  /** A small line above the title. Blog cards carry one; the product cards do not. */
  kicker?: string;
  title: string;
  sub?: string;
  /** Show the site's address at the foot. Blog cards only. */
  address?: boolean;
  backdrop: OgBackdrop;
  /** Picks the frame and rotation of the backdrop, so cards differ. */
  seed: number;
}

const BACKDROPS: OgBackdrop[] = ["corners", "wave", "blob", "ripple"];

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const ogCards: OgCard[] = [
  // The product cards say one thing each: no kicker, no address.
  {
    id: "home",
    title: "Agents that do cool things.",
    sub: "A framework with primitives for all your agent\u2019s needs.",
    backdrop: "corners",
    seed: 1,
  },
  {
    id: "foundry",
    brand: "Glove Foundry",
    title: "Agentic systems that do cool things.",
    sub: "A framework with primitives for all your agentic system\u2019s needs.",
    backdrop: "wave",
    seed: 3,
  },
  {
    id: "docs",
    brand: "Glove Docs",
    title: "Build your harness the right way.",
    sub: "A primitive for every part of an agent harness.",
    backdrop: "ripple",
    seed: 7,
  },
  {
    id: "blog",
    kicker: "Blog",
    title: "What shipped, and what it is for.",
    sub: "Release notes and writing from the Glove project.",
    address: true,
    backdrop: "blob",
    seed: 5,
  },
  ...posts.map((post): OgCard => {
    const seed = hash(post.slug);
    return {
      id: `blog/${post.slug}`,
      kicker: `Blog · ${formatDate(post.date)}`,
      title: post.title,
      address: true,
      backdrop: BACKDROPS[seed % BACKDROPS.length],
      seed,
    };
  }),
];

export function ogCard(id: string): OgCard | undefined {
  return ogCards.find((card) => card.id === id);
}

/** The committed image for a card. */
export function ogImage(id: string): string {
  return id === "home" ? "/og.jpg" : `/og/${id}.jpg`;
}

export const OG_SIZE = { width: 1200, height: 630 } as const;
