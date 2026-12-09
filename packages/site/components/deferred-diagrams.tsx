// Figures for deferred tools: the /docs/deferred-tools page and the
// last-thing-an-agent-does post. Colours come from globals.css (`.dg-*`).

import type { ReactNode } from "react";
import { ArrowDefs, Box, Edge, Figure } from "./diagrams";

/**
 * One turn with a deferred tool in it: the call is checked and acknowledged
 * when the model makes it, the model finishes its reply, the reply is
 * delivered, and only then does the tool run.
 */
export function DeferredTimeline({ caption }: { caption?: ReactNode }) {
  const m = "dt";
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            A deferred call is checked and answered when the model makes it, and runs after the reply. If the
            turn is interrupted or fails before then, the call is dropped and the conversation records that it
            did not run.
          </>
        )
      }
    >
      <div className="dg-scroll">
        <svg
          viewBox="0 0 880 290"
          role="img"
          aria-label="The model calls end_call. Glove checks permission and input, queues the call and answers with an acknowledgement. The model writes its final reply. Once the reply is delivered, end_call runs and what it did is saved to history for the next turn. If the turn is interrupted or fails first, the call is dropped and recorded as not run."
          className="dg-svg"
        >
          <ArrowDefs m={m} />

          <text x={10} y={30} textAnchor="start" className="dg-label">the model is still working</text>
          <text x={870} y={30} textAnchor="end" className="dg-label">the model has stopped</text>

          <Box x={10} y={44} w={148} h={64} title="calls end_call" sub="permission · input" />
          <Box x={188} y={44} w={148} h={64} title="acknowledged" sub="queued, not run" tone="harness" />
          <Box x={366} y={44} w={148} h={64} title="final reply" sub="“Thanks, goodbye.”" />
          <Box x={544} y={44} w={148} h={64} title="reply delivered" sub="streamed · spoken" tone="harness" dashed />
          <Box x={722} y={44} w={148} h={64} title="end_call runs" sub="do(input)" tone="harness" on />
          <Edge m={m} d="M158,76 L186,76" />
          <Edge m={m} d="M336,76 L364,76" />
          <Edge m={m} d="M514,76 L542,76" />
          <Edge m={m} d="M692,76 L720,76" on />

          {/* the turn did not get that far */}
          <Edge m={m} d="M440,108 L440,188" dashed />
          <Edge m={m} d="M618,108 C618,150 530,150 506,188" dashed />
          <Box x={366} y={190} w={148} h={64} title="dropped" sub="recorded: did not run" dashed />
          <text x={354} y={150} textAnchor="end" className="dg-label">interrupted or failed</text>

          <Edge m={m} d="M796,108 L796,188" on />
          <Box x={722} y={190} w={148} h={64} title="saved to history" sub="the next turn reads it" tone="harness" />
        </svg>
      </div>
    </Figure>
  );
}
