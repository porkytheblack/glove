"use client";

import { GrainGradient } from "@paper-design/shaders-react";
import type { OgBackdrop } from "@/lib/og";

// The light palette of the landing hero: mint, amber and lilac on the page's
// near-white. Cards are light whatever theme the browser taking the picture
// is in.
const PAPER = "#F6F8F7";
const PALETTES: string[][] = [
  ["#BFE3D0", "#9ED4B8", "#F1D6A8", "#CFC6F0"],
  ["#9ED4B8", "#CFE3F5", "#CFC6F0", "#BFE3D0"],
  ["#F1D6A8", "#BFE3D0", "#9ED4B8", "#E9C9D9"],
];

const fill = { position: "absolute", inset: 0, width: "100%", height: "100%" } as const;

/** A still frame of the landing page's grain gradient. `seed` picks the frame, palette and turn. */
export function OgBackdropCanvas({ backdrop, seed }: { backdrop: OgBackdrop; seed: number }) {
  return (
    <GrainGradient
      aria-hidden="true"
      style={fill}
      colorBack={PAPER}
      colors={PALETTES[seed % PALETTES.length]}
      shape={backdrop}
      softness={backdrop === "corners" ? 0.8 : 0.9}
      intensity={backdrop === "corners" ? 0.45 : 0.55}
      noise={0.3}
      scale={backdrop === "ripple" ? 1.6 : 1}
      rotation={backdrop === "corners" ? 0 : (seed % 8) * 45}
      speed={0}
      frame={(seed % 40) * 900}
    />
  );
}
