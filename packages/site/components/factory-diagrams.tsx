// Figures for the pages on factories. Colours come from globals.css (`.dg-*`),
// and the shapes from diagrams.tsx. What moves in steps is a FlowStory.

import type { ReactNode } from "react";
import { ArrowDefs, Box, Edge, Figure } from "./diagrams";
import { FlowStory } from "./flow-story";

/** One drawing in its frame. */
function Drawing({ m, viewBox, label, caption, children }: { m: string; viewBox: string; label: string; caption: ReactNode; children: ReactNode }) {
  return (
    <Figure wide caption={caption}>
      <div className="dg-scroll">
        <svg viewBox={viewBox} role="img" aria-label={label} className="dg-svg">
          <ArrowDefs m={m} />
          {children}
        </svg>
      </div>
    </Figure>
  );
}

function Group({ x, y, w, h, label, tone = "neutral" }: { x: number; y: number; w: number; h: number; label: string; tone?: "neutral" | "system" }) {
  return (
    <g className={`dg-group tone-${tone}`}>
      <rect x={x} y={y} width={w} height={h} rx={10} />
      <text x={x + 14} y={y + 20} className="dg-group-label">{label}</text>
    </g>
  );
}

/** Two ways to write a definition, and what follows from it. */
export function FactoryPipeline() {
  const m = "fp";
  return (
    <Drawing
      m={m}
      viewBox="0 0 880 236"
      label="An agent.ts gives one definition, and a factory.yaml gives one for each agent in it. Agents are created from definitions as data, and every run is assembled from the definition, the agent's data and the message."
      caption="A factory gives definitions, as an agent.ts does. Everything after that is the same for both."
    >
      <Box x={10} y={24} w={190} h={64} title="agent.ts" sub="defineAgent, one agent" />
      <Box x={10} y={148} w={190} h={64} title="factory.yaml" sub="one agent or several" on />
      <Box x={270} y={86} w={170} h={64} title="definition" sub="a kind of agent" tone="system" />
      <Box x={500} y={86} w={160} h={64} title="agent" sub="one, with its own data" tone="system" />
      <Box x={720} y={86} w={150} h={64} title="run" sub="for each message" tone="system" />
      <Edge m={m} d="M200,56 C240,56 232,106 268,106" />
      <Edge m={m} d="M200,180 C240,180 232,130 268,130" on />
      <Edge m={m} d="M440,118 L498,118" />
      <Edge m={m} d="M660,118 L718,118" />
    </Drawing>
  );
}

/** What is in the YAML, and which files it names. */
export function FactoryFolder() {
  const m = "ff";
  return (
    <Drawing
      m={m}
      viewBox="0 0 880 330"
      label="In the folder agents/support, factory.yaml names files beside it: tools, apps with their transmissions and events, actions, and text or code through from."
      caption="What an agent is, is in the YAML. What it can do is in the files that the YAML names."
    >
      <Group x={10} y={10} w={860} h={308} label="agents/support/" tone="system" />
      <Box x={40} y={132} w={190} h={76} title="factory.yaml" sub="who, what for, when" on />
      <Box x={400} y={42} w={440} h={52} title="tools/find-ticket.tool.ts" sub="tools: [find-ticket]" tone="system" />
      <Box x={400} y={108} w={440} h={52} title="apps/helpdesk.app.ts" sub="installations: [{ app: helpdesk }]" tone="system" />
      <Box x={400} y={174} w={440} h={52} title="transmissions/tickets.transmission.ts" sub="transmission: tickets" tone="system" />
      <Box x={400} y={240} w={440} h={52} title="promises.md" sub="instructions: { from: ./promises.md }" tone="system" />
      <Edge m={m} d="M230,150 C320,150 310,68 398,68" />
      <Edge m={m} d="M230,164 C320,164 310,134 398,134" />
      <Edge m={m} d="M230,178 C320,178 310,200 398,200" />
      <Edge m={m} d="M230,192 C320,192 310,266 398,266" />
    </Drawing>
  );
}

/** An agent that gets to know a company, and then works for it. */
export function FactoryStages() {
  return (
    <FlowStory
      id="factory-stages"
      viewBox="0 0 880 236"
      label="A new agent begins in the stage welcome. It asks until the goals are settled, calls next_stage, and is in the stage everyday from then on."
      boxes={[
        { id: "you", x: 10, y: 88, w: 150, h: 64, title: "you", sub: "know the company" },
        { id: "welcome", x: 250, y: 88, w: 180, h: 64, title: "welcome", sub: "the first stage", tone: "system" },
        { id: "goals", x: 250, y: 10, w: 180, h: 50, title: "goals", sub: "customers, promises", tone: "harness" },
        { id: "everyday", x: 620, y: 88, w: 180, h: 64, title: "everyday", sub: "context.stage", tone: "system" },
        { id: "schedules", x: 620, y: 178, w: 180, h: 50, title: "schedules", sub: "every Friday" },
      ]}
      edges={[
        { id: "ask", d: "M250,108 L162,108" },
        { id: "answer", d: "M160,134 L248,134" },
        { id: "settle", d: "M340,88 L340,62" },
        { id: "next", d: "M430,120 L618,120" },
        { id: "begin", d: "M710,152 L710,176" },
      ]}
      steps={[
        { lit: ["welcome", "ask", "you"], packet: { edge: "ask", label: "question" }, title: "A new agent asks", text: <>It is in the first stage, and does what the stage says: find out how the company does support.</> },
        { lit: ["you", "answer", "welcome", "settle", "goals"], packet: { edge: "answer", label: "answer" }, title: "Goals keep count", text: <>Each answer settles an item. Until all of them are settled, the agent can&apos;t go on to the next stage.</> },
        { lit: ["welcome", "next", "everyday"], packet: { edge: "next", label: "next_stage" }, title: "The stage ends", text: <>The agent calls <code>next_stage</code>. Foundry writes <code>everyday</code> to its <code>context.stage</code>.</> },
        { lit: ["everyday", "begin", "schedules"], packet: { edge: "begin", label: "on" }, title: "Everyday work begins", text: <>The schedules of the new stage are on at once. Its instructions and tools count from the next message.</> },
      ]}
    />
  );
}
