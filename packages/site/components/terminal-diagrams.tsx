// The figure of the terminals-and-caches post. Colours come from globals.css (`.dg-*`).

import type { ReactNode } from "react";
import { ArrowDefs, Box, Edge, Figure } from "./diagrams";

/**
 * A question that is asked on Monday and answered on Wednesday: the turn that
 * asks ends, nothing runs in between, and the answer is stored before anybody
 * is told of it.
 */
export function AnswerTimeline({ caption }: { caption?: ReactNode }) {
  const m = "at";
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            Nothing waits between the question and the answer. The tap is stored first and counts from then on.
            If the agent can&apos;t be told at that moment, it is told later, once.
          </>
        )
      }
    >
      <div className="dg-scroll">
        <svg
          viewBox="0 0 880 270"
          role="img"
          aria-label="On Monday the agent asks and its turn ends. Nothing runs until Wednesday, when Jo taps. The answer is stored, the agent is told once, and a turn of its own begins. If the server is down when Jo's answer is stored, the agent is told when it starts again."
          className="dg-svg"
        >
          <ArrowDefs m={m} />

          <text x={10} y={30} textAnchor="start" className="dg-label">Monday, 17:10</text>
          <text x={870} y={30} textAnchor="end" className="dg-label">Wednesday, 8:02</text>

          <Box x={10} y={44} w={148} h={64} title="the agent asks" sub="terminal opens" />
          <Box x={188} y={44} w={148} h={64} title="its turn ends" sub="nothing is running" dashed />
          <Box x={366} y={44} w={148} h={64} title="Jo taps" sub="from the link" on />
          <Box x={544} y={44} w={148} h={64} title="answer stored" sub="from now on it counts" tone="harness" />
          <Box x={722} y={44} w={148} h={64} title="the agent hears" sub="a turn of its own" tone="harness" on />
          <Edge m={m} d="M158,76 L186,76" />
          <Edge m={m} d="M336,76 L364,76" dashed />
          <Edge m={m} d="M514,76 L542,76" on />
          <Edge m={m} d="M692,76 L720,76" on />

          {/* the server was down */}
          <Edge m={m} d="M618,108 L618,168" dashed />
          <Box x={544} y={170} w={148} h={64} title="server is down" sub="the answer is kept" dashed />
          <Edge m={m} d="M692,202 C780,202 796,170 796,110" dashed />
          <text x={786} y={222} textAnchor="middle" className="dg-label">told at the start</text>
        </svg>
      </div>
    </Figure>
  );
}
