import type { ReactNode } from "react";
import Link from "next/link";
import { CodeBlock } from "@/components/code-block";
import { SECTIONS, type Section } from "./format";

export const metadata = {
  title: "Factory format",
  description:
    "Every field of a factory.yaml: what it holds and what it means, with examples. Names, paths and from, places in texts, environment variables, installations, playbooks, schedules, goals and stages.",
};

/** `code` and [links](to) in a text. Keeps the tables plain data. */
function md(text: string): ReactNode {
  return text.split(/(`[^`]*`|\[[^\]]*\]\([^)]*\))/).map((part, index) => {
    if (part.startsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(part);
    return link ? <a key={index} href={link[2]}>{link[1]}</a> : part;
  });
}

function SectionOf({ id, title, intro, fields, notes, example }: Section) {
  return (
    <>
      <h2 id={id}>{title}</h2>
      <p>{md(intro)}</p>
      {fields && (
        <table className="format-table">
          <thead><tr><th>{id === "places" || id === "names" ? "Kind" : "Field"}</th><th>{id === "places" || id === "names" ? "Written as" : "Holds"}</th><th>Means</th></tr></thead>
          <tbody>
            {fields.map(([name, holds, meaning]) => (
              <tr key={name} id={`${id}-${name}`}>
                <td><a href={`#${id}-${name}`}><code>{name}</code></a></td>
                <td>{md(holds)}</td>
                <td>{md(meaning)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {notes && <ul>{notes.map((text) => <li key={text}>{md(text)}</li>)}</ul>}
      {example && <CodeBlock language="yaml" filename={/^(env|agents|models):/.test(example) ? "agents/support/factory.yaml" : "one agent of a factory.yaml"} code={example} />}
    </>
  );
}

export default function FactoryFormatPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Build agents / Factories</span>
      <h1>Factory format</h1>
      <p className="blog-lede">
        Every field of a <code>factory.yaml</code>, for looking things up. To learn by making
        one, begin with <Link href="/foundry/docs/factories/tutorial">Build a factory</Link>.
      </p>
      <p>
        Everything that isn&apos;t required can be left out, and then means what it means in{" "}
        <Link href="/foundry/docs/composition"><code>defineAgent</code></Link>. Each field has an
        address: click its name, and copy it from the address bar.
      </p>

      <h2 id="contents">Contents</h2>
      <ul>
        {SECTIONS.map(({ id, title }) => <li key={id}><a href={`#${id}`}>{title}</a></li>)}
        <li><a href="#check">Checking</a></li>
      </ul>

      {SECTIONS.map((section) => <SectionOf key={section.id} {...section} />)}

      <h2 id="check">Checking</h2>
      <CodeBlock filename="terminal" language="bash" code={`npx glove-foundry check            # the project in this folder
npx glove-foundry check ../support # another one`} />
      <p>
        It reads every factory, and lists each agent with its route, tools, installations,
        schedules and playbooks, the names of the variables that each factory takes, and what it uses of registries. When
        something is wrong, it lists all of it with the lines, and exits with 1:
      </p>
      <CodeBlock filename="output" language="text" code={`agents/support/factory.yaml can't be used:
  line 9, agents.desk.tools[0]: There is no tool "find-tickets" in this folder. There are "file-issue", "find-ticket".`} />
      <p>
        A <a href="#environment">variable</a> without a default has to be given for a check too,
        also where it runs in CI. When Foundry starts, a factory that can&apos;t be used stops
        nothing else: its agents rest, and Foundry says why.
      </p>
      <p>
        In code, <code>loadFactory</code> does the same. <code>{"{ env, registries }"}</code> says
        what the factory is given, and where registries other than <code>./host</code> are:
      </p>
      <CodeBlock filename="scripts/list-agents.ts" language="typescript" code={`import { loadFactory, FactoryError } from "glove-foundry/factories";

try {
  const factory = await loadFactory("agents/support/factory.yaml");
  for (const [name, definition] of await factory.agents()) console.log(name, definition.description);
} catch (error) {
  if (!(error instanceof FactoryError)) throw error;
  for (const { line, path, message } of error.problems) console.error(line, path, message);
}`} />

      <h2 id="related">Related</h2>
      <ul>
        <li><Link href="/foundry/docs/factories">Factories</Link>, the overview</li>
        <li><Link href="/foundry/docs/factories/tutorial">Build a factory</Link>, step by step</li>
        <li><Link href="/foundry/docs/automation">Automation</Link>: schedules and playbooks</li>
        <li><Link href="/foundry/docs/capabilities">Capabilities</Link>: tools, apps and MCP servers</li>
      </ul>
    </article>
  );
}
