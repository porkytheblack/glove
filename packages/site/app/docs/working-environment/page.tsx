import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/working-environment");

const tableWrapStyle: React.CSSProperties = {
  overflowX: "auto",
  WebkitOverflowScrolling: "touch",
  marginTop: "1.5rem",
  marginBottom: "1.5rem",
};
const tableStyle: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "0.875rem",
  minWidth: "540px",
};
const thStyle: React.CSSProperties = {
  textAlign: "left",
  padding: "0.75rem 1rem",
  color: "var(--text-secondary)",
  fontWeight: 500,
  fontFamily: "var(--mono)",
  whiteSpace: "nowrap",
};
const thDescStyle: React.CSSProperties = {
  ...thStyle,
  fontFamily: undefined,
  whiteSpace: "normal",
};
const headRowStyle: React.CSSProperties = {
  borderBottom: "1px solid var(--border)",
};
const bodyRowStyle: React.CSSProperties = {
  borderBottom: "1px solid var(--border-subtle)",
};
const propCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  fontFamily: "var(--mono)",
  color: "var(--accent)",
  whiteSpace: "nowrap",
  fontSize: "0.825rem",
};
const typeCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  fontFamily: "var(--mono)",
  color: "var(--text-secondary)",
  whiteSpace: "nowrap",
  fontSize: "0.825rem",
};
const descCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  color: "var(--text-secondary)",
  whiteSpace: "normal",
  minWidth: "200px",
};
const calloutStyle: React.CSSProperties = {
  borderLeft: "2px solid var(--accent)",
  padding: "0.25rem 1.25rem",
  margin: "1.5rem 0",
  color: "var(--text-secondary)",
};
const warnStyle: React.CSSProperties = {
  ...calloutStyle,
  borderLeftColor: "var(--warn, #e4b879)",
};
const statGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: "0.9rem",
  margin: "2rem 0",
};
const statTileStyle: React.CSSProperties = {
  border: "1px solid var(--border-subtle)",
  borderRadius: "12px",
  background: "var(--bg-elevated)",
  padding: "1.25rem 1.35rem",
};
const statNumStyle: React.CSSProperties = {
  fontFamily: "var(--mono)",
  fontSize: "1.5rem",
  fontWeight: 500,
  color: "var(--accent)",
  letterSpacing: "-0.02em",
  marginBottom: "0.5rem",
};
const statLabelStyle: React.CSSProperties = {
  fontSize: "0.82rem",
  color: "var(--text-tertiary)",
  lineHeight: 1.55,
};

function PropTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: [string, string, string][];
}) {
  return (
    <div style={tableWrapStyle}>
      <table style={tableStyle}>
        <thead>
          <tr style={headRowStyle}>
            {headers.map((h, i) => (
              <th key={h} style={i < 2 ? thStyle : thDescStyle}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([prop, type, desc]) => (
            <tr key={prop + type} style={bodyRowStyle}>
              <td style={propCell}>{prop}</td>
              <td style={typeCell}>{type}</td>
              <td style={descCell}>{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function WorkingEnvironmentPage() {
  return (
    <div className="docs-content">
      <h1>Working Environment</h1>

      <p>
        <code>glove-working-environment</code> gives an agent{" "}
        <strong>a filesystem and a script runtime</strong> instead of a fixed menu
        of tools. The model does not pick from a list of document actions — it
        writes code against your files, saves that code, and runs it again next
        time.
      </p>

      <p>
        Where <a href="/docs/scratchpad">the database emulator</a> is a
        stateless-per-call REPL, this is a place where state{" "}
        <strong>accumulates</strong>. A tool call ends when it returns. A script
        stays.
      </p>

      <CodeBlock
        code={`import { createWorkingEnvironment, mountWorkingEnvironment } from "glove-working-environment";
import { documents } from "glove-env-documents";
import { spreadsheets } from "glove-env-spreadsheets";

const env = await createWorkingEnvironment({
  stdlib: [documents(), spreadsheets()],
  limits: { runTimeoutMs: 60_000 },
});

// Structural — no glove-core dependency in the package.
mountWorkingEnvironment(agent, { env });

await env.mount("./report.pdf", "/inbox/report.pdf");   // door in
const files = await env.export("/out/**");              // door out`}
        language="typescript"
      />

      <div style={calloutStyle}>
        A full working app is in <code>examples/document-desk</code>: chat on the
        left, the code the agent is writing on the right, and the filesystem you
        are both working in behind a button.
      </div>

      {/* ================================================================== */}
      {/* TREE                                                               */}
      {/* ================================================================== */}
      <h2 id="tree">The tree</h2>

      <p>
        One sandboxed, in-memory virtual filesystem holds inputs, scripts,
        intermediates, outputs, docs and history. Scripts have no ambient network,
        host filesystem, or process access. External capabilities require an
        explicit host-mounted adapter: scripts execute in a{" "}
        <code>vm</code> context whose scope contains only what the host injected.
      </p>

      <PropTable
        headers={["Path", "Written by", "What it is"]}
        rows={[
          ["/inbox", "host", "Inputs you mounted. The model's starting point."],
          ["/scripts", "model", "Its persistent library. Each .js gets a generated .d.ts sibling; `ls /scripts` is the capability catalogue."],
          ["/skills", "environment", "Worked recipes, materialised at startup. Read-only."],
          ["/std", "environment", "One directory per module — its types and README. Read-only."],
          ["/tmp", "model", "Intermediates and spilled run output."],
          ["/out", "model", "Deliverables. This is what the host exports."],
          ["/.env", "environment", "Orientation and bookkeeping."],
        ]}
      />

      <p>
        The model-facing surface is a closed verb set:{" "}
        <code>write_file</code>, <code>edit_file</code>, <code>read_file</code>,{" "}
        <code>ls</code>, <code>grep</code>, <code>describe</code>,{" "}
        <code>rm</code>, <code>mv</code>, <code>cp</code>,{" "}
        <code>run_script</code>, <code>run_tests</code>,{" "}
        <code>checkpoint</code>, <code>undo</code>, <code>redo</code>,{" "}
        <code>history</code>. Every script is validated at write time — it must{" "}
        <code>export default async function (args)</code>, and its imports must
        resolve — so a broken script is caught before a run is spent on it.
      </p>

      <p>
        <code>mountWorkingEnvironment</code> takes <code>include(verb, ctx)</code>{" "}
        and <code>filter(verbs, ctx)</code> to choose, before every model
        request, which verbs that request is offered: say, no <code>rm</code>{" "}
        or <code>mv</code> until the user has asked for a cleanup. With neither,
        every verb is offered. Names carry the <code>toolPrefix</code> when you
        set one. See <a href="/docs/per-request">Per-request tools</a>.
      </p>

      <p>
        Scripts run in <strong>worker threads</strong>. That is not an
        optimisation: <code>worker.terminate()</code> is the only mechanism that
        stops a compute-bound script regardless of what it is doing, which is what
        makes the wall-clock limit real rather than advisory.
      </p>

      {/* ================================================================== */}
      {/* STORAGE                                                            */}
      {/* ================================================================== */}
      <h2 id="storage">Where the tree lives</h2>

      <p>
        The filesystem is pluggable — <code>filesystem</code> takes any{" "}
        <code>Vfs</code>. Three ship, and which you want depends on why you are
        asking.
      </p>

      <PropTable
        headers={["Backend", "Use when", "Cost"]}
        rows={[
          ["inMemoryFs()", "Default. The tree is a data structure, so snapshot and restore are near-free.", "heap, per environment"],
          ["hostDirectory(dir)", "Point the agent at a real corpus. Copy-on-write — nothing on disk changes until commit().", "reads fall through to disk"],
          ["cachedRemote(store)", "The tree outgrows the heap, or other systems must read the files directly.", "one round trip per file read/write"],
        ]}
      />

      <p>
        Orthogonal to the backend: <code>readOnlyPaths</code> fences directories
        the agent can read but never mutate — the rule the environment already
        applies to <code>/std</code>, made configurable.
      </p>

      <CodeBlock
        code={`const env = await createWorkingEnvironment({
  filesystem: hostDirectory("./project"),
  readOnlyPaths: ["/src"],     // read and grep the source; write only elsewhere
});
await env.mount("./handbook.pdf", "/src/handbook.pdf");   // the host door stays open`}
        language="typescript"
      />

      <p>
        Enforced at the core mutation gateway, so it binds the model verbs,
        scripts going through <code>env:fs</code>, and adapters alike — and the
        refusal names the zone and the fix (copy to <code>/tmp</code>, work on
        the copy). The orientation file announces each zone up front, so the
        model learns the boundary by reading, not by being refused.
      </p>

      <p>
        For plain persistence across restarts, none of those is the answer —{" "}
        <code>snapshot()</code> is. It serializes the whole tree, empty
        directories and mtimes included, to one object:
      </p>

      <CodeBlock
        code={`await s3.put(\`sessions/\${id}.json\`, JSON.stringify(await env.snapshot()));

// …later
const env = await createWorkingEnvironment({
  filesystem: fromSnapshot(saved),
  stdlib: [documents()],
});`}
        language="typescript"
      />

      <p>
        One round trip per session instead of one per file, and atomic. Reach
        for <code>cachedRemote</code> only when you need the files to exist as
        individual objects.
      </p>

      <h3>Object storage, and why the index matters</h3>

      <p>
        You supply the backend — four methods (<code>get</code>,{" "}
        <code>put</code>, <code>delete</code>, <code>list</code>), which is all
        S3, GCS, R2 and Azure Blob have in common, and why this package depends
        on none of them.
      </p>

      <CodeBlock
        code={`const env = await createWorkingEnvironment({
  filesystem: await cachedRemote(myStore, { prefix: \`sessions/\${id}/\` }),
});`}
        language="typescript"
      />

      <div style={warnStyle}>
        It is <code>cachedRemote</code> rather than <code>remote</code> for a
        reason. The <code>Vfs</code> contract has three whole-tree operations
        and they are not cold paths — <code>totalSize()</code> runs on{" "}
        <strong>every write</strong>, and <code>files()</code> backs glob, grep,
        recursive rm and checkpoint fork. Passed straight through, that is a
        full bucket LIST per write.
      </div>

      <p>
        So the structural index — paths, sizes, mtimes, which directories exist
        — stays in memory and is maintained on every mutation. Only file{" "}
        <em>content</em> crosses the network:{" "}
        <code>files()</code>, <code>list()</code>, <code>stat()</code>,{" "}
        <code>exists()</code> and <code>totalSize()</code> cost zero round
        trips. The index is updated only <em>after</em> the store confirms a
        write, so a failed put leaves it honest rather than claiming a file
        that is not there.
      </p>

      <p>
        One thing it does not do: <strong>distributed locking</strong>. The
        environment serializes its own mutations within a process, but two
        hosts on one prefix would race on version rings and run history. Give
        every session its own prefix — which also makes cleanup a single
        delete-by-prefix.
      </p>

      {/* ================================================================== */}
      {/* ROUTES                                                             */}
      {/* ================================================================== */}
      <h2 id="routes">Four routes to expose a capability</h2>

      <p>
        This is the decision to get right. The <em>shape</em> of the library picks
        the route — and the wrong route fails quietly rather than loudly.
      </p>

      <PropTable
        headers={["Library shape", "Route", "Call style"]}
        rows={[
          ["Does I/O — reads or writes files, calls out", "defineAdapter", "async"],
          ["Stateful builder — new X(), chained mutation, terminal save", "defineBuilder / defineBuilders", "async"],
          ["Pure computation — no I/O, no state", "definePureModule", "synchronous"],
          ["Not a library at all — an MCP server, a Glove tool, any async fn", "defineTools", "async"],
        ]}
      />

      <h3>Pure computation → <code>definePureModule</code></h3>

      <p>
        Adapter calls cross a thread, so every adapter binding is asynchronous.
        That is right for I/O and silently wrong for a library whose whole idiom is
        synchronous.
      </p>

      <div style={warnStyle}>
        Through an async binding, <code>sumBy(rows, &apos;n&apos;)</code> without{" "}
        <code>await</code> returns a stringified promise — and{" "}
        <strong>the run reports success</strong>. Inside a synchronous callback,{" "}
        <code>keys.map(k =&gt; camelCase(k))</code>, there is no correct spelling
        at all.
      </div>

      <p>
        <code>definePureModule</code> imports the package{" "}
        <strong>inside the worker</strong> and binds it directly into the vm
        context, so calls never leave the thread and stay synchronous. Sync is the
        forgiving direction: <code>await</code> on a plain value is a no-op, while
        a missed <code>await</code> on a promise is silent garbage.
      </p>

      <CodeBlock
        code={`import { definePureModule } from "glove-working-environment";

definePureModule({
  name: "lodash",
  from: "lodash",
  description: "Lodash utilities for shaping data.",
  pick: ["groupBy", "sumBy", "orderBy", "uniqBy", "camelCase", "cloneDeep"],
})

// …and the model writes ordinary lodash, with no wrong syntax available:
//   import { groupBy, sumBy } from 'env:lodash';
//   const byRegion = groupBy(rows, 'region');
//   const total = sumBy(rows, r => r.revenue);`}
        language="typescript"
      />

      <p>
        That is the entire integration. No bundling step, no hand-written types, no
        VFS bytes. Generated at creation:{" "}
        <code>/std/&lt;name&gt;/index.d.ts</code> with accurate{" "}
        <strong>synchronous</strong> declarations, and a README carrying the exact
        import line.
      </p>

      <div style={warnStyle}>
        <strong><code>pick</code> is the sandbox boundary, not a convenience.</strong>{" "}
        Picked functions run in the worker&apos;s realm, outside the vm. Never pick a
        string-to-code member — <code>_.template</code> compiles with{" "}
        <code>Function(source)</code>, which is arbitrary code execution outside the
        sandbox. Prototype members are refused at definition time; every other name
        is verified against the real module when the environment is created, so a
        typo fails there rather than as <code>undefined</code> in a script.
      </div>

      <h3>Builder APIs → <code>defineBuilder</code></h3>

      <p>
        A builder API cannot be deep-copied across a thread — a{" "}
        <code>Proxy</code> whose behaviour lives in its traps has no own keys, so a
        copy of it is <code>{"{}"}</code>. Instead the calls are{" "}
        <strong>recorded</strong> in-context as a flat op list and replayed
        host-side when a terminal call fires. Chained calls, property reads and
        passing one node into another all survive.
      </p>

      <p>
        This is how <code>glove-env-slides</code> and{" "}
        <code>glove-env-spreadsheets</code> expose pptxgenjs and exceljs{" "}
        <em>unchanged</em> — the model writes the library&apos;s real API, the one
        it already knows from training.
      </p>

      <h3>Capabilities → <code>defineTools</code></h3>

      <p>
        The three routes above wrap <em>libraries</em>. This one wraps whatever
        the host already has as a tool — an MCP server, a Glove tool, a plain
        async function — and turns it into a module scripts import.
      </p>

      <CodeBlock
        code={`import { defineTools } from "glove-working-environment";
import { fnsFromMcp, fnFromTool, defineFn } from "glove-scratchpad/fns";

const env = await createWorkingEnvironment({
  stdlib: [
    documents(),
    slides(),
    defineTools({ name: "github", fns: await fnsFromMcp(gh) }),   // a whole MCP server
    defineTools({
      name: "workspace",
      fns: [fnFromTool(searchInbox), defineFn({ name: "today", handler: () => todayIso() })],
      docs: "Tokens belong to the workspace bot. \`since\` is inclusive.",
    }),
  ],
});`}
        language="typescript"
      />

      <div style={calloutStyle}>
        <strong>A tool call puts its whole result in the context window. A tool
        call from a script puts the result in a variable.</strong> That is the
        entire argument — and it is the same context discipline the rest of this
        environment applies to files, applied to capabilities.
      </div>

      <CodeBlock
        code={`import { list_pull_requests } from 'env:github';
import { create } from 'env:slides';

export default async function () {
  const prs = await list_pull_requests({ repo: 'you/repo', since: '2026-08-01' });
  const byAuthor = Object.groupBy(prs, (p) => p.author);
  await create('/out/week.pptx', {
    slides: Object.entries(byAuthor).map(([author, items]) => ({
      title: author, bullets: items.map((p) => p.title),
    })),
  });
  return \`\${prs.length} PRs from \${Object.keys(byAuthor).length} people\`;
}`}
        language="javascript"
      />

      <p>
        Two hundred pull requests, a thousand emails, a year of calendar events —
        the model writes the loop that reduces them and only the last line comes
        back. And because the capability lands beside{" "}
        <code>env:documents</code> and <code>env:slides</code>, &quot;a PDF of all
        my emails&quot; stops being two systems and becomes one script.
      </p>

      <div style={calloutStyle}>
        Measured on exactly that request. With this repository&apos;s real{" "}
        <code>git log</code> mounted as <code>env:github</code>,{" "}
        <code>z-ai/glm-4.6</code> produced the deck in 18 turns for{" "}
        <strong>$0.026</strong> — wrote a script, got one export name wrong and
        fixed it from the error, pulled <strong>100 commits into a variable</strong>,
        grouped them into six themes inside the script, built the{" "}
        <code>.pptx</code>, checked it, and handed it over. Only the summary
        reached the context window.
      </div>

      <p>
        The <code>ToolFn</code> shape is declared structurally, so{" "}
        <code>glove-scratchpad/fns</code>&apos; builders drop straight in while
        this package keeps its zero dependencies. Anything matching{" "}
        <code>{"{ name, description?, inputSchema?, call(args) }"}</code>{" "}
        qualifies. Types and a README are generated from the input schemas —
        enums arrive as unions, not as <code>string</code>.
      </p>

      <div style={warnStyle}>
        <strong>Write-time validation cannot fire a real effect.</strong> Every
        script write executes the module&apos;s top level against a read-only
        environment. For a filesystem adapter that is merely wasteful; for a
        capability it would mean the email goes out when the script is{" "}
        <em>saved</em>. A top-level call is refused with the fix attached — move
        it inside the default export.
      </div>

      {/* ================================================================== */}
      {/* ADAPTERS                                                           */}
      {/* ================================================================== */}
      <h2 id="adapters">Format adapters</h2>

      <p>
        The core is zero-dependency. Heavy format libraries ship as separate{" "}
        <code>glove-env-*</code> packages, each mounting as one{" "}
        <code>env:</code> module. Mount as many as the work needs.
      </p>

      <PropTable
        headers={["Package", "Module", "What the agent gets"]}
        rows={[
          ["glove-env-documents", "env:documents", "PDF and DOCX from one spec; merge, split, stamp, extract text. Full docx API via builder."],
          ["glove-env-spreadsheets", "env:spreadsheets", ".xlsx as plain-JSON records with paging; CSV both ways; the exceljs Workbook for styling."],
          ["glove-env-images", "env:images", "resize, convert, crop, rotate, composite, contact sheets — without decoding pixels into context."],
          ["glove-env-slides", "env:slides", ".pptx generation and read-back; the pptxgenjs builder API unchanged."],
          ["glove-env-zip", "env:archives", "zip, tar, tar.gz both directions. No dependencies — node:zlib only."],
          ["glove-env-media", "env:media", "audio/video via bundled ffmpeg — describe, thumbnail, frames, clip, transcode."],
          ["glove-env-render", "env:render", "rasterize a PDF, deck or Word file to page PNGs — so the agent can look at what it made. A .pptx works with nothing installed, via a layout schematic."],
          ["glove-env-motion", "env:motion", "a React scene to an mp4, GIF, PNG frames or a still — deterministically. React Native Reanimated scenes render unchanged."],
          ["glove-env-fetch", "env:fetch", "HTTP calls, downloads/uploads, forms and multipart with host policy, DNS/IP protection and credential aliases."],
          ["glove-env-secret", "env:secret", "Host keystore with scoped names/references, optional reveal/writes and persistence outside the VFS."],
          ["glove-env-ocr", "env:ocr", "scanned PDFs and photos of documents to text with per-page confidence — Tesseract WASM, no network."],
          ["glove-env-email", "env:email", "open .eml and Outlook .msg files — headers, body, and attachments written into the tree for the other adapters."],
          ["glove-env-base", "env:base", "mount a knowledge base (pages, blocks, collections) as markdown and records — bring a provider for your backend."],
          ["glove-env-unlock", "(shared)", "unlock(input, output, { password }) for password-protected PDF, Office and ZIP files, exported by the documents, spreadsheets, slides, archives, render and OCR modules."],
        ]}
      />

      <p>
        The adapter table on{" "}
        <a href="/docs/packages#glove-env-*">All Packages</a> lists them too:{" "}
        <a href="/docs/packages#glove-env-render">render</a>,{" "}
        <a href="/docs/packages#glove-env-motion">motion</a>,{" "}
        <a href="/docs/packages#glove-env-ocr">OCR</a>,{" "}
        <a href="/docs/packages#glove-env-email">email</a>,{" "}
        <a href="/docs/packages#glove-env-base">base</a> and{" "}
        <a href="/docs/packages#glove-env-unlock">unlock</a>.
      </p>

      <p>
        Every one of them leads with <code>describe(path)</code>: a summary of a
        file that costs a few dozen tokens and never pulls the bytes into the
        context window. It is the orientation verb, and the environment routes the
        generic <code>describe</code> to whichever module recognises the format by
        its magic bytes.
      </p>

      {/* ================================================================== */}
      {/* SEEING                                                             */}
      {/* ================================================================== */}
      <h2 id="seeing">Letting the agent see its own work</h2>

      <p>
        Everything above verifies by reading text back. That finds a wrong
        number and misses a table running off the page, a chart with no bars, or
        a title overlapping its subtitle — the defects a person notices in the
        first second.
      </p>

      <p>
        Wire a vision model and a <code>view_image</code> verb appears. Leave it
        out and the verb is absent from the tool set entirely: an agent is never
        shown a capability that would fail on use.
      </p>

      <CodeBlock
        code={`import { render } from "glove-env-render";

const env = await createWorkingEnvironment({
  stdlib: [documents(), render()],
  vision: {
    // One function, not a model adapter — so this package keeps its zero
    // dependencies and works with whatever you already have.
    async describe({ bytes, mediaType, prompt }) {
      return await myVisionModel(bytes, mediaType, prompt);
    },
  },
});`}
        language="typescript"
      />

      <p>
        The verb takes a path and a <strong>question</strong>, and rasterizes
        documents on the way — so checking a PDF is one call rather than
        render-then-look:
      </p>

      <CodeBlock
        code={`view_image({
  path: '/out/report.pdf',
  prompt: 'This should list four regions with a total. Name every region and
           figure you can see, and say whether any text is cut off or overlapping.'
})

// A later page or slide, still without a render step:
view_image({ path: '/out/deck.pptx', page: 3, prompt: 'Is this slide blank?' })`}
        language="javascript"
      />

      <div style={calloutStyle}>
        Measured against a report carrying two deliberate defects — a row pushed
        off the right edge and a subtitle overlapping the title — a commodity
        vision model reported both, without being told what to look for.
      </div>

      <p>
        An empty prompt is refused with an example. &quot;Describe this
        image&quot; costs the same as a real question and answers far less: say
        what you <em>expected</em>, then ask what is actually there.
      </p>

      <p>
        Any adapter can be the renderer — declare <code>renders</code> alongside
        a <code>render(input, outDir, opts?)</code> binding.{" "}
        <code>glove-env-render</code> does it for PDFs and images with no system
        dependency, and for Office formats through headless LibreOffice.
      </p>

      <p>
        A <code>.pptx</code> is the exception that needs nothing installed. With
        no LibreOffice it is drawn from its own OOXML geometry as a{" "}
        <strong>layout schematic</strong> — every shape&apos;s real frame and
        real text, to scale, with no theme, fonts or charts. The result carries{" "}
        <code>approximate: true</code> and the image is captioned as one, so it
        cannot be mistaken for a render. It answers the positional questions,
        which is most of what goes wrong: what is off the slide, what overlaps,
        what came out empty.
      </p>

      {/* ================================================================== */}
      {/* MOTION                                                             */}
      {/* ================================================================== */}
      <h2 id="motion">Things that move</h2>

      <p>
        <code>glove-env-motion</code> is the adapter for output that is not a
        document. The agent writes a React component; a video, an animated GIF,
        PNG frames or a still image comes out. The browser is the drawing
        surface, which is why one capability covers an animated explainer, a
        title card and a chart image — it is <code>env:motion</code>, not{" "}
        <code>env:video</code>.
      </p>

      <CodeBlock
        code={`import { motion, MOTION_LIMITS } from "glove-env-motion";

const env = await createWorkingEnvironment({
  stdlib: [motion()],
  limits: MOTION_LIMITS,   // renders need more than the 30s default script budget
});`}
        language="typescript"
      />

      <p>
        React, the Babel toolchain and ffmpeg ship <em>with</em> the package. An
        installed Chrome, Edge or Chromium is found automatically on macOS,
        Windows and Linux; only a bare container needs{" "}
        <code>npx playwright-core install chromium</code>. Add{" "}
        <code>react-native-reanimated</code> and{" "}
        <code>react-native-web</code> and React Native motion code renders
        unchanged, worklets included.
      </p>

      <p>
        The hard part is that a browser animation is a function of wall-clock
        time, so screenshotting the same scene twice gives two different
        pictures. Time is therefore <strong>replaced</strong>, not measured:
        before any scene code runs, <code>requestAnimationFrame</code> becomes a
        queue nobody drains except the renderer, and{" "}
        <code>performance.now()</code> returns a number it sets. One advance is
        one frame. Two independent runs of the same 60-frame scene produce
        byte-identical PNGs, which is what makes a re-render after an edit a real
        diff.
      </p>

      <p>
        Scenes come in two shapes and the caller picks neither. A{" "}
        <code>useFrame()</code> scene is a pure function of the frame number; a
        Reanimated scene is driven by its own clock. The renderer advances{" "}
        <em>both</em> signals every frame, and each is inert for the other kind
        — so any scene animates with no configuration, and frame{" "}
        <em>f</em> is always <em>t = f/fps</em>.
      </p>

      <p>
        Two things are configuration rather than code, and both fail loudly on
        purpose. Renders are slow — a frame is a screenshot — so a render is
        refused <em>before it starts</em> if the environment&apos;s{" "}
        <code>runTimeoutMs</code> cannot cover it, naming the exact limit to set
        rather than timing out halfway. And{" "}
        <code>glove-motion-doctor</code> answers &quot;can this host
        render?&quot; from a shell, with the fix command on every failing row;
        the same checks feed <code>capabilities()</code> at runtime and the
        generated <code>/std/motion/README.md</code> the agent reads.
      </p>

      <p>
        One thing worth knowing before you preview a render: a Chromium built{" "}
        <em>without proprietary codecs</em> — including the one{" "}
        <code>playwright-core</code> installs — cannot decode H.264, and shows a
        black rectangle with working controls rather than an error. The file is
        fine; Chrome, Edge, Safari and Firefox all play it. Render{" "}
        <code>.webm</code> if your viewer is that kind of Chromium.
      </p>

      {/* ================================================================== */}
      {/* DELIVERING                                                         */}
      {/* ================================================================== */}
      <h2 id="delivering">Handing the work over</h2>

      <p>
        Writing a file to <code>/out</code> makes a file. <code>present</code>{" "}
        <em>delivers</em> it — and the distinction earns its keep because{" "}
        <code>/out</code> accumulates. By the end of a task it holds drafts, a
        superseded version, and the spreadsheet that fed the report. Only the
        agent knows which of those was the answer, so without an explicit
        hand-off the host is left guessing from filenames and timestamps.
      </p>

      <CodeBlock
        code={`const env = await createWorkingEnvironment({
  onPresent: async ({ name, bytes, mediaType, caption }) => {
    await sendToUser({ name, bytes, mediaType, caption });   // upload, attach, stream — your call
  },
});

// The agent then calls:
//   present({ path: '/out/q2-review.pptx',
//             caption: 'Q2 review, 8 slides — revenue by region, East flagged as the outlier.' })`}
        language="typescript"
      />

      <p>
        Wired on the same terms as <code>view_image</code>: no receiver, no verb.
        The path must be under <code>/out</code> — presenting from{" "}
        <code>/tmp</code> would ship an intermediate and presenting from{" "}
        <code>/inbox</code> would echo the person&apos;s own upload back at them
        as work. The refusal names the fix, and making the agent copy the file
        first <em>is</em> the check: it forces a decision about what is finished.
      </p>

      <p>
        The caption is required, and an empty one is refused with an example. The
        person reads it in place of the filename, and{" "}
        <code>report.pdf</code> is not a description. A matching{" "}
        <code>/skills/delivering.md</code> appears alongside the verb, and stays
        absent without it — a recipe for a capability that is not offered is how
        an agent learns to hallucinate the call.
      </p>

      {/* ================================================================== */}
      {/* AUTHORING                                                          */}
      {/* ================================================================== */}
      <h2 id="authoring">Authoring your own</h2>

      <CodeBlock
        code={`import { defineAdapter } from "glove-working-environment";

export const invoices = () =>
  defineAdapter({
    name: "invoices",
    description: "Read and reconcile invoices from the billing system.",
    types: \`export function fetch(id: string): Promise<Invoice>;\`,
    docs: "# env:invoices\\n\\nWorked examples go here.",
    skills: [{ name: "reconcile", summary: "…", body: "…" }],
    create(vfs, ctx) {
      return {
        async fetch(id: string) { /* … */ },
      };
    },
  });`}
        language="typescript"
      />

      <p>
        <code>create</code> is the capability boundary, and it is called{" "}
        <strong>twice</strong> — once read-only, to validate scripts at write time
        without letting that validation perform side effects. Every function it
        exposes is wrapped so failures read{" "}
        <code>env:&lt;name&gt;.&lt;fn&gt;: …</code>, and arguments arrive
        deep-copied as host-realm values.
      </p>

      <p>
        Test with <code>glove-working-environment/testing</code>.{" "}
        <code>createAdapterTestEnv(adapter)</code> returns{" "}
        <code>{"{ env, fs, script(), runScript(), audit() }"}</code>, and{" "}
        <strong>
          <code>audit()</code> fails the build when your <code>types</code> and
          the real bindings disagree in either direction
        </strong>{" "}
        — a declared function that does not exist, or an undeclared one that does.
      </p>

      {/* ================================================================== */}
      {/* NEXT.JS                                                            */}
      {/* ================================================================== */}
      <h2 id="nextjs">Hosting it in Next.js</h2>

      <p>
        The agent must run <strong>server-side</strong>. This is the inverse of the
        usual <a href="/docs/react">glove-react</a> arrangement:{" "}
        <code>createChatHandler</code> is a model proxy for tools that execute in
        the browser, and these tools cannot. Run{" "}
        <code>processRequest</code> in a route and forward the agent&apos;s own
        event stream as SSE.
      </p>

      <p>Two bundler traps, both of which surface far from their cause:</p>

      <CodeBlock
        code={`// next.config.ts
const EXTERNAL = [
  "glove-working-environment",
  "glove-env-documents",
  "glove-env-spreadsheets",
  "glove-env-images",
  "glove-env-slides",
  "glove-env-zip",
  "glove-env-render",
  "glove-env-motion",
  "glove-env-fetch",
  "glove-env-secret",
  "sharp",        // native
  "pdfjs-dist",   // ships its own worker and dislikes being rewritten
  "playwright-core",
];

const nextConfig: NextConfig = {
  // 1. The worker pool locates its entry relative to its own module URL.
  //    Bundled, that URL points into a Next chunk and the worker is not
  //    beside it — failing at the first run_script, not at build time.
  serverExternalPackages: EXTERNAL,

  // 2. MONOREPO ONLY. Next matches the list above against the RESOLVED path,
  //    and resolves with symlinks:true hardcoded. A pnpm workspace link
  //    resolves to ../../packages/<name> — no node_modules segment, no match,
  //    bundled anyway. Symptom: "Can't resolve './worker-dev.mjs'".
  webpack: (config, { isServer }) => {
    if (!isServer) return config;
    const existing = Array.isArray(config.externals) ? config.externals : [];
    config.externals = [
      ({ request }, callback) =>
        request && EXTERNAL.some((p) => request === p || request.startsWith(\`\${p}/\`))
          ? callback(undefined, \`module \${request}\`)
          : callback(),
      ...existing,
    ];
    return config;
  },
};`}
        language="typescript"
      />

      {/* ================================================================== */}
      {/* MEASURED                                                           */}
      {/* ================================================================== */}
      <h2 id="measured">What makes models succeed</h2>

      <p>
        Measured over 90 runs — five document/data scenarios, three open models,
        six repetitions each — with programmatic checks and a strong-model judge.
        The harness is <code>examples/analyst-desk</code>.
      </p>

      <div style={statGridStyle}>
        <div style={statTileStyle}>
          <div style={statNumStyle}>92%</div>
          <div style={statLabelStyle}>produced a deliverable</div>
        </div>
        <div style={statTileStyle}>
          <div style={statNumStyle}>64%</div>
          <div style={statLabelStyle}>≥80% of the facts correct</div>
        </div>
        <div style={statTileStyle}>
          <div style={statNumStyle}>54%</div>
          <div style={statLabelStyle}>fully correct, every check</div>
        </div>
        <div style={statTileStyle}>
          <div style={statNumStyle}>15/18</div>
          <div style={statLabelStyle}>on the scenario needing a real library API — the highest in the suite</div>
        </div>
      </div>

      <p>
        Three findings worth carrying into your own build:
      </p>

      <p>
        <strong>Guessed imports are the number one failure.</strong> Not misused
        APIs — misremembered import lines. That is why{" "}
        <code>/skills/imports.md</code> exists, why the environment corrects wrong
        import names at <em>write</em> time rather than at run time, and why your
        system prompt should point at <code>/skills/README.md</code> first.
      </p>

      <p>
        <strong>Exposing the real library beat a simplified wrapper.</strong> The
        scenario that required the genuine pptxgenjs surface scored highest of all
        five. A model already knows these libraries; a bespoke wrapper throws that
        knowledge away and asks it to learn yours.
      </p>

      <p>
        <strong>Never let a large document into the context window.</strong> An
        80-page report is roughly 200KB of text against an 8KB response cap.
        Extract to a file and <code>grep</code> it — searching is not an
        optimisation here, it is the only thing that works.
      </p>

      {/* ================================================================== */}
      {/* LIMITS                                                             */}
      {/* ================================================================== */}
      <h2 id="http-secrets">HTTP files and host secrets</h2>
      <p>
        Mount <code>fetchFiles()</code> from <code>glove-env-fetch</code> for
        <code> env:fetch.request/download/upload</code>. Responses land in VFS files;
        requests support text, JSON, file bytes, forms and multipart uploads.
        Host domain/origin policy applies to every redirect. Native transport
        blocks non-public DNS/IP destinations, requires exact private-network
        opt-ins, and refuses HTTPS downgrades. A custom transport must enforce
        equivalent DNS/IP and TLS safety itself.
      </p>
      <p>
        Mount <code>secret()</code> from <code>glove-env-secret</code> for scoped
        key metadata and references. Configure fetch credential aliases against
        the same tenant-scoped host store; scripts do not need plaintext tokens.
        Reveal and writes default off. Snapshots exclude store values and host
        network grants, so re-supply them on restore. Run cancellation, timeout
        and shutdown abort pending HTTP work.
      </p>
      <p>
        Follow the <a href="https://github.com/porkytheblack/glove/blob/main/packages/glove-working-environment/HTTP-AND-SECRETS.md">HTTP and secrets guide</a>
        {" "}for host setup and scripts. Mounted environments also include
        <code> /skills/http-files.md</code> and <code>/skills/secret-references.md</code>.
      </p>

      <h2 id="limits">What this is not</h2>

      <p>
        It is not a container. Scripts have no ambient network, host filesystem
        or process access; adapters explicitly grant external capabilities. A picked pure-module function runs in the
        worker&apos;s realm — the <code>pick</code> allowlist is doing real
        security work, and a string-to-code member defeats it.
      </p>

      <p>
        It is not a generate-and-evaluate loop. The environment gives the model a
        place to work and honest errors when it gets something wrong; deciding
        whether the output is <em>good</em>, and retrying if not, is the host&apos;s
        job.
      </p>

      <p>
        The filesystem is in-memory by default, so it is host heap, per
        environment. A host running many agents in one process must size{" "}
        <code>limits.maxBytes</code> accordingly and call{" "}
        <code>env.close()</code> when a session ends to release its worker
        threads.
      </p>

      {/* ================================================================== */}
      {/* RELATED                                                            */}
      {/* ================================================================== */}
      <h2 id="classifier">Classifiers in scripts</h2>
      <p>
        Add <code>classifierEnv(jev())</code> from{" "}
        <code>glove-classifier/env</code> to <code>stdlib</code> and scripts can{" "}
        <code>import &#123; many, is, pick &#125; from &apos;env:classifier&apos;</code>.
        A script can judge every email in <code>/inbox</code> in one parallel call
        and return the few that matter, so the agent reads three messages instead
        of four hundred. The module ships a <code>classifier-triage</code> skill.
        See <a href="/docs/classifier#code">Classifier Models</a>.
      </p>

      <h2 id="related">Related</h2>
      <p>
        For a stateless-per-call surface over a fixed set of capabilities, see{" "}
        <a href="/docs/scratchpad">the database emulator</a> — same goal (one tool
        instead of dozens), different trade: SQL over resources rather than a
        filesystem the model builds on.
      </p>
    </div>
  );
}
