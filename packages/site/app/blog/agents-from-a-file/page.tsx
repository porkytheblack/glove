import Link from "next/link";
import { BlogPostHeader } from "@/components/blog-post-header";
import { CodeBlock } from "@/components/code-block";
import { FactoryPipeline, FactoryStages } from "@/components/factory-diagrams";
import { getPost, postMetadata } from "@/lib/blog";

const post = getPost("agents-from-a-file")!;

export const metadata = postMetadata(post);

export default async function Post() {
  return (
    <div className="docs-content">
      <BlogPostHeader post={post} />

      <p className="blog-lede">
        Open the code of an agent and count the lines that decide something. Usually there are few. The rest says who
        it is, which model it runs on, what it may use, when it acts and who helps it. That part can now be a YAML
        file.
      </p>

      <h2 id="same-fields">The same agent, written down</h2>

      <p>
        A <Link href="/foundry/docs/factories">factory</Link> is a <code>factory.yaml</code> in the folder where an{" "}
        <code>agent.ts</code> would be. It has the fields of <code>defineAgent</code>:
      </p>

      <CodeBlock
        language="yaml"
        filename="agents/support/factory.yaml"
        code={`models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }
  fast: { provider: anthropic, model: claude-haiku-5-5 }

agents:
  desk:
    description: A support agent for one company
    model: balanced
    systemPrompt: You are support for {{context.company}}.
    tools: [find-ticket]
    installations:
      - { app: helpdesk, config: { queue: billing } }
    playbooks:
      - name: new-tickets
        transmission: tickets
        match: { event: ticket-created }
        directives: [{ action: answer, instruction: Draft an answer. }]
    schedules:
      - { name: morning, cron: 30 8 * * 1-5, message: Say which tickets matter today. }
    durableSubagents:
      bug-writer: { agent: bug-writer }

  bug-writer:
    description: Files one clear issue for each bug
    model: fast
    systemPrompt: Check that nobody has reported it yet, then file it.
    tools: [find-ticket, file-issue]`}
      />

      <p>
        Two agents, how they work together, what wakes them. You can read it aloud to somebody who has never seen
        TypeScript, and they can tell you what is wrong with it.
      </p>

      <h2 id="code">What stays in code</h2>

      <p>
        Finding a ticket is a function, and <code>find-ticket</code> is the name of the file that has it:{" "}
        <code>tools/find-ticket.tool.ts</code>. The helpdesk is an app in <code>apps/helpdesk.app.ts</code>, which
        knows how tickets come in and how to sign in. The factory only says who has it.
      </p>

      <p>
        When a field needs more than a value, <code>{"{ from: ./hours.ts, export: turns }"}</code> takes it from a
        module, and an agent that is mostly logic stays an <code>agent.ts</code> beside the others.
      </p>

      <FactoryPipeline />

      <h2 id="stages">Getting to know somebody first</h2>

      <p>
        Agents that work for a person nearly always begin with questions. What do you need, when does it suit you,
        what should I never do? After that they should stop asking and work. In a factory those are{" "}
        <Link href="/foundry/docs/factories/spec#stages">stages</Link>:
      </p>

      <CodeBlock
        language="yaml"
        filename="agents/support/factory.yaml"
        code={`agents:
  desk:
    stages:
      welcome:
        systemPrompt: Find out how this company does support. Ask one question at a time.
        until: You know who their customers are and what you may promise them.
        goals:
          program:
            goals:
              - key: company
                title: Know the company
                objective: Learn enough to answer its customers
                items:
                  - { key: customers, label: Who the customers are }
                  - { key: promises, label: What support may promise }
      everyday:
        schedules:
          - { name: week, cron: 0 16 * * 5, message: Sum up what customers asked about. }`}
      />

      <p>
        The goals keep count of what is still unknown, and the agent can&apos;t leave the stage before they are
        settled. The weekly summary begins when there is something to sum up.
      </p>

      <FactoryStages />

      <h2 id="mistakes">Mistakes show before it runs</h2>

      <p>
        YAML has no compiler, so Foundry checks a factory against your project: every field, every name, and the
        settings of every installed app.
      </p>

      <CodeBlock
        language="text"
        filename="npx glove-foundry check"
        code={`agents/support/factory.yaml can't be used:
  line 10, agents.desk.tools[0]: There is no tool "find-tickets" in this folder. There are "file-issue", "find-ticket".`}
      />

      <p>
        That also makes a factory something that a program can write. Let a form in your product produce one, or an
        agent, and give it what <code>check</code> says until nothing is left.
      </p>

      <h2 id="try">Try it</h2>

      <p>
        <Link href="/foundry/docs/factories/tutorial">Build a factory</Link> goes from an empty folder to a support
        desk with two agents, one step at a time. The{" "}
        <Link href="/foundry/docs/factories/spec">factory format</Link> lists every field.
      </p>
    </div>
  );
}
