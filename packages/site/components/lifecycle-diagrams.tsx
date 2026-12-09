// Figures for per-request control: the /docs/per-request page and the
// agent-lifecycles post. Mechanism pictures are SVG in a scroll container;
// structural ones (stages, the plan matrix) are HTML so they reflow on a
// phone. Colours come from globals.css (`.dg-*`, `.lc-*`).

import type { ReactNode } from "react";
import { ArrowDefs, Box, Edge, Figure } from "./diagrams";

// ─── before every model request ───────────────────────────────────────────

/**
 * What Glove works out before each model request: the model, the compaction
 * settings and the tools, all from the agent's state at that moment. The REPL
 * follows the tools. After every tool step it runs again.
 */
export function RequestAnatomy({ caption }: { caption?: ReactNode }) {
  const m = "ra";
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            Before every model request, between tool steps too, Glove asks three questions of the agent&apos;s
            state: which model, which limits, which tools. Tools narrow in three steps; the REPL can reach only
            what the request offers. Nothing is rebuilt between requests.
          </>
        )
      }
    >
      <div className="dg-scroll">
        <svg
          viewBox="0 0 880 430"
          role="img"
          aria-label="State feeds model(), compaction_config() and tool selection. Tools narrow from registered through include, group filter and filterTools to the offered set, which goes to the model request and sets the REPL's scope. After each tool step the whole thing runs again."
          className="dg-svg"
        >
          <ArrowDefs m={m} />

          {/* the loop back: every tool step asks again */}
          <Edge m={m} d="M748,52 C748,4 96,4 96,38" dashed />
          <text x={422} y={33} textAnchor="middle" className="dg-label">after each tool step, all of this runs again</text>

          <Box x={24} y={40} w={144} h={64} title="state" sub="stage · plan · messages" />

          <Box x={300} y={40} w={230} h={56} title="model()" sub="the adapter for this request" tone="harness" />
          <Box x={300} y={120} w={230} h={56} title="compaction_config()" sub="turn and token limits" tone="harness" />
          <Edge m={m} d="M168,64 L298,66" />
          <Edge m={m} d="M168,92 L298,144" />

          <Box x={640} y={52} w={216} h={112} title="model request" sub="adapter · limits · offered tools" tone="harness" on />
          <Edge m={m} d="M530,68 L638,84" />
          <Edge m={m} d="M530,148 L638,134" />

          {/* tool selection narrows left to right */}
          <Edge m={m} d="M96,104 L96,234" label="ctx: { messages, tools, signal }" lx={106} ly={212} anchor="start" />
          <Box x={24} y={236} w={144} h={58} title="registered" sub="24 tools" />
          <Box x={196} y={236} w={144} h={58} title="include" sub="each tool · 18 left" tone="harness" />
          <Box x={368} y={236} w={144} h={58} title="group filter" sub="each set · 12 left" tone="harness" />
          <Box x={540} y={236} w={144} h={58} title="filterTools" sub="everything · 9 left" tone="harness" />
          <Box x={712} y={236} w={144} h={58} title="offered" sub="9 tools" tone="harness" on />
          <Edge m={m} d="M168,265 L194,265" />
          <Edge m={m} d="M340,265 L366,265" />
          <Edge m={m} d="M512,265 L538,265" />
          <Edge m={m} d="M684,265 L710,265" />
          <Edge m={m} d="M784,236 L784,166" on />

          <text x={358} y={332} textAnchor="middle" className="dg-sub">a tool left out is refused if the model calls it anyway</text>

          <Box x={640} y={352} w={216} h={56} title="REPL scope" sub="functions whose tool is offered" tone="harness" />
          <Edge m={m} d="M784,294 L784,350" />
        </svg>
      </div>
    </Figure>
  );
}

// ─── the lifecycle ─────────────────────────────────────────────────────────

const TIERS = ["fast", "balanced", "strong", "frontier"] as const;
type Tier = (typeof TIERS)[number];

function Pips({ level, of = 4, label }: { level: number; of?: number; label: string }) {
  return (
    <span className="lc-pips" aria-label={label}>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className={i < level ? "on" : ""} />
      ))}
    </span>
  );
}

function ToolMeter({ n, of = 16 }: { n: number; of?: number }) {
  return (
    <span className="lc-meter" aria-label={`${n} of ${of} tools`}>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className={i < n ? "on" : ""} />
      ))}
    </span>
  );
}

interface Stage {
  readonly name: string;
  readonly moment: string;
  readonly tier: Tier;
  readonly guidance: string;
  readonly tools: number;
  readonly toolsNote: string;
  readonly repl?: boolean;
}

const STAGES: ReadonlyArray<Stage> = [
  {
    name: "Onboarding",
    moment: "First session. Learn who they are and get them one result.",
    tier: "fast",
    guidance: "Prescriptive: a fixed path, one question at a time.",
    tools: 3,
    toolsNote: "profile, preferences, one demo action",
  },
  {
    name: "Setup",
    moment: "Connect their accounts and bring in their data.",
    tier: "fast",
    guidance: "Task-focused: connect, check, explain what changed.",
    tools: 6,
    toolsNote: "connectors, auth checks, import",
  },
  {
    name: "Everyday",
    moment: "Regular work across the tools they connected.",
    tier: "balanced",
    guidance: "Standard: do the task, confirm side effects.",
    tools: 11,
    toolsNote: "the core set",
  },
  {
    name: "Power user",
    moment: "Long, multi-step work they trust it with.",
    tier: "frontier",
    guidance: "Brief: plan, batch, ask less.",
    tools: 16,
    toolsNote: "everything, and code over it",
    repl: true,
  },
];

/** Four stages, and what the agent should be in each: model, guidance, tools. */
export function LifecycleStages({ caption }: { caption?: ReactNode }) {
  return (
    <Figure
      wide
      caption={
        caption ??
        "One agent, four stages. The user moves left to right, and sometimes back. What the agent runs on and what it is offered should follow them."
      }
    >
      <ol className="lc-stages" aria-label="Agent lifecycle stages">
        {STAGES.map((stage, index) => (
          <li key={stage.name} className="lc-stage">
            <div className="lc-stage-head">
              <span className="lc-n">{String(index + 1).padStart(2, "0")}</span>
              <span className="lc-name">{stage.name}</span>
            </div>
            <p className="lc-moment">{stage.moment}</p>
            <dl className="lc-rows">
              <dt>model</dt>
              <dd>
                <Pips level={TIERS.indexOf(stage.tier) + 1} label={`${stage.tier} model`} />
                <span>{stage.tier}</span>
              </dd>
              <dt>guidance</dt>
              <dd>{stage.guidance}</dd>
              <dt>tools</dt>
              <dd className="lc-tools">
                <ToolMeter n={stage.tools} />
                <span>
                  {stage.tools} · {stage.toolsNote}
                  {stage.repl ? " · REPL" : ""}
                </span>
              </dd>
            </dl>
          </li>
        ))}
      </ol>
    </Figure>
  );
}

// ─── plans × stages ────────────────────────────────────────────────────────

const STAGE_WANTS: ReadonlyArray<Tier> = ["fast", "fast", "balanced", "frontier"];
const PLANS: ReadonlyArray<{ name: string; ceiling: Tier; context: string; repl: boolean }> = [
  { name: "Free", ceiling: "fast", context: "40k", repl: false },
  { name: "Pro", ceiling: "balanced", context: "100k", repl: false },
  { name: "Max", ceiling: "strong", context: "200k", repl: true },
  { name: "Ultra", ceiling: "frontier", context: "400k", repl: true },
];

/** The plan sets a ceiling, the stage picks within it: min(stage wants, plan allows). */
export function PlanMatrix({ caption }: { caption?: ReactNode }) {
  const stageNames = STAGES.map((stage) => stage.name);
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            Each cell is <code>min(what the stage wants, what the plan allows)</code>; dimmed cells are where the
            plan caps the stage. Onboarding runs the fast model on every plan: it follows a script, and speed is
            what a new user notices. The plan also sets the context budget and whether power users get the REPL.
          </>
        )
      }
    >
      <div className="lc-matrix-wrap">
        <table className="lc-matrix">
          <thead>
            <tr>
              <th scope="col">plan</th>
              {stageNames.map((name) => (
                <th key={name} scope="col">{name}</th>
              ))}
              <th scope="col">context</th>
              <th scope="col">REPL</th>
            </tr>
          </thead>
          <tbody>
            {PLANS.map((plan) => (
              <tr key={plan.name}>
                <th scope="row">{plan.name}</th>
                {STAGE_WANTS.map((want, index) => {
                  const tier = TIERS[Math.min(TIERS.indexOf(want), TIERS.indexOf(plan.ceiling))];
                  const capped = TIERS.indexOf(want) > TIERS.indexOf(plan.ceiling);
                  return (
                    <td key={stageNames[index]} className={capped ? "capped" : ""}>
                      <Pips level={TIERS.indexOf(tier) + 1} label={`${tier} model`} />
                      <span>{tier}</span>
                    </td>
                  );
                })}
                <td className="lc-mono">{plan.context}</td>
                <td className="lc-mono">{plan.repl ? "power users" : "no"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Figure>
  );
}

// ─── a stage change in the middle of a turn ────────────────────────────────

/**
 * One turn: the user finishes setup, a tool step completes the goal, and the
 * very next model request runs on the everyday model with the core tools.
 */
export function MidTurnSwitch({ caption }: { caption?: ReactNode }) {
  const m = "mt";
  const steps: ReadonlyArray<{ x: number; title: string; sub: string; on?: boolean; tool?: boolean }> = [
    { x: 24, title: "request 1", sub: "fast · 6 tools" },
    { x: 200, title: "finish_setup", sub: "tool step", tool: true },
    { x: 376, title: "request 2", sub: "balanced · 11 tools", on: true },
    { x: 552, title: "search_mail", sub: "tool step · newly offered", tool: true },
    { x: 728, title: "request 3", sub: "balanced · answers", on: true },
  ];
  return (
    <Figure
      wide
      caption={
        caption ?? (
          <>
            One turn, three model requests. The tool step completes the setup goal, its hook records the new stage,
            and request 2 runs on the balanced model with the core tools, one of which it uses straight away. Same
            conversation, same turn, no rebuild.
          </>
        )
      }
    >
      <div className="dg-scroll">
        <svg
          viewBox="0 0 900 290"
          role="img"
          aria-label="A turn of three model requests. Request 1 runs on the fast model with six tools; the finish_setup tool step completes the setup goal; requests 2 and 3 run on the balanced model with eleven tools, and request 2 calls one of the newly offered tools."
          className="dg-svg"
        >
          <ArrowDefs m={m} />
          <text x={24} y={30} className="dg-group-label lc-svg-label">one turn</text>

          {steps.map((step, index) => (
            <g key={step.title}>
              <Box
                x={step.x}
                y={48}
                w={144}
                h={58}
                title={step.title}
                sub={step.sub}
                tone={step.tool ? "neutral" : "harness"}
                on={step.on}
                dashed={step.tool}
              />
              {index < steps.length - 1 && (
                <Edge m={m} d={`M${step.x + 144},77 L${step.x + 174},77`} on={index >= 1} />
              )}
            </g>
          ))}

          {/* the moment the stage changes */}
          <line x1={360} y1={40} x2={360} y2={262} className="lc-marker" />
          <text x={368} y={136} className="dg-label lc-marker-label">goal onComplete → stage = everyday</text>

          {/* what model() and the tool selection answered, request by request */}
          <text x={24} y={170} className="dg-sub">model()</text>
          <rect x={92} y={156} width={252} height={22} rx={4} className="lc-lane" />
          <text x={104} y={171} className="dg-label">fast</text>
          <rect x={376} y={156} width={496} height={22} rx={4} className="lc-lane on" />
          <text x={388} y={171} className="dg-label lc-lane-on-label">balanced</text>

          <text x={24} y={214} className="dg-sub">tools</text>
          <rect x={92} y={200} width={252} height={22} rx={4} className="lc-lane" />
          <text x={104} y={215} className="dg-label">6 offered</text>
          <rect x={376} y={200} width={496} height={22} rx={4} className="lc-lane on" />
          <text x={388} y={215} className="dg-label lc-lane-on-label">11 offered · the core set</text>

          <text x={24} y={258} className="dg-sub">store</text>
          <rect x={92} y={244} width={780} height={22} rx={4} className="lc-lane" />
          <text x={104} y={259} className="dg-label">one conversation, untouched</text>
        </svg>
      </div>
    </Figure>
  );
}
