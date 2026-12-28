// The figure of the post about the vault. Colours come from globals.css (`.dg-*`).

import type { ReactNode } from "react";
import { ArrowDefs, Box, Edge, Figure } from "./diagrams";

/**
 * One use of a secret, there and back: which parts have the reference, which
 * have the value, and where the value is taken out of the answer again.
 */
export function SecretPath({ caption }: { caption?: ReactNode }) {
  const m = "sp";
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            One use of a key, there and back. The agent, your application and its database have the reference.
            Jo&apos;s phone and the executor have the key, and so does the shop it is for.
          </>
        )
      }
    >
      <div className="dg-scroll">
        <svg
          viewBox="0 0 880 262"
          role="img"
          aria-label="The agent writes a reference. Your application asks Jo. Jo's phone opens the key after a yes and passes it to the executor, sealed. The executor sends the request with the real key to the shop. The shop's answer goes back to the executor, which takes the key out of it, and then to the agent, which reads a label where the key was."
          className="dg-svg"
        >
          <ArrowDefs m={m} />

          <g className="dg-group tone-harness">
            <rect x={354} y={14} width={524} height={176} rx={10} />
            <text x={368} y={36} className="dg-group-label">the real key is only in here</text>
          </g>

          <Box x={10} y={54} w={148} h={64} title="the agent" sub="writes a reference" />
          <Box x={188} y={54} w={148} h={64} title="your application" sub="asks Jo" />
          <Box x={366} y={54} w={148} h={64} title="Jo's phone" sub="opens it after a yes" tone="harness" on />
          <Box x={544} y={54} w={148} h={64} title="the executor" sub="puts it in" tone="harness" on />
          <Box x={722} y={54} w={148} h={64} title="the shop" sub="an ordinary request" tone="harness" on />
          <Edge m={m} d="M158,86 L186,86" />
          <Edge m={m} d="M336,86 L364,86" />
          <Edge m={m} d="M514,86 L542,86" on />
          <Edge m={m} d="M692,86 L720,86" on />

          {/* the way back */}
          <Edge m={m} d="M796,118 L796,160 L646,160 L646,120" on label="the shop's answer" lx={721} ly={178} />
          <Edge m={m} d="M590,118 L590,226 L84,226 L84,120" label="the answer, with ‹Shop key value› where the key was" lx={337} ly={248} />
        </svg>
      </div>
    </Figure>
  );
}
