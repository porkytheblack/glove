import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/execution", {
  description:
    "Mount browser scripting and persistent sandbox capabilities on Glove agents, with optional shared Station hosting in Foundry.",
});
export default function ExecutionPage() {
  return <article className="docs-content">
    <h1>Browsers &amp; sandboxes</h1>
    <p className="blog-lede"><code>glove-execution</code> gives an existing agent browser workflows and a persistent coding sandbox. The agent keeps its model; adapters own the connection to the resource backend.</p>
    <p>Use it when the agent needs to inspect websites, interact with a page, write files, execute commands, or run a service. There are backends for Station 3 (<code>glove-execution/station</code>) and <a href="https://kuiper.sh/docs/browsers/">Kuiper</a> (<code>glove-execution/kuiper</code>), and one for <a href="#cdp">any other Chrome</a> (<code>glove-execution/cdp</code>). The default package entrypoint uses portable JavaScript and Web APIs.</p>
    <h2 id="family">Where it fits</h2>
    <figure><img src="/foundry/operator/family.svg" width={1200} height={610} alt="Glove core supplies the agent loop, independent packages mount capabilities, and Foundry optionally hosts their resources on its managed Station." /><figcaption>Choose capability packages independently, then choose the application's hosting and persistence adapters.</figcaption></figure>
    <table><thead><tr><th>Package</th><th>Responsibility</th></tr></thead><tbody>
      <tr><td><code>glove-core</code></td><td>Portable agent loop, model, tools, stores and transient context.</td></tr>
      <tr><td><code>glove-js</code></td><td>A bounded interpreter for composing registered functions into one program.</td></tr>
      <tr><td><code>glove-execution</code></td><td>Browser and sandbox mounts, with scoped resource access through adapters.</td></tr>
      <tr><td><code>glove-working-environment</code> / <code>glove-vfs</code></td><td>Workspace files, scripts, checkpoints and artifact composition. They remain distinct from a live container or browser process.</td></tr>
      <tr><td><code>glove-memory</code></td><td>Context, entities, episodes and resources. Applications choose scope and what to retrieve.</td></tr>
      <tr><td><code>glove-foundry</code></td><td>Application assembly, instances, conversations, schedules and managed execution.</td></tr>
    </tbody></table>
    <h2 id="mount">Mount on an existing agent</h2>
    <CodeBlock language="bash" code="pnpm add glove-execution station-browser-use station-client" />
    <CodeBlock language="typescript" filename="Agent setup" code={`import { mountBrowser, mountSandbox } from "glove-execution";

// The application supplies scoped adapters. Configure the agent's model normally.
const browser = mountBrowser(agent, { adapter: browserAdapter });
const sandbox = mountSandbox(agent, { adapter: sandboxAdapter });

try {
  await agent.processRequest("Inspect a site and build a small demo.");
} finally {
  await Promise.allSettled([browser.close(), sandbox.close()]);
}`} />
    <p>Mounting exposes <code>execute_browser</code> and <code>execute_sandbox</code>. It does not open a browser or create a sandbox automatically. <code>surface: &quot;tools&quot;</code> exposes direct operations instead of scripting. The mount neither requires nor replaces a model.</p>
    <p>Both mounts take <code>include(fn, ctx)</code> and <code>filter(fns, ctx)</code> over the adapter&apos;s operations, given as functions named <code>browser__…</code> or <code>sandbox__…</code>. Before every model request they decide which operations that request can use. On the script surface, <code>execute_browser</code> and <code>execute_sandbox</code> stay offered; the choice decides what <code>fns()</code> and <code>describe()</code> list and what a script can call, and a call outside it fails with <code>&hellip; is not available in this request</code>. A scoped script mount leaves the catalog out of the system prompt, since it can change between requests. With <code>surface: &quot;tools&quot;</code> each operation is its own tool, so the same options choose which operation tools are offered. With neither, every operation is available. See <a href="/docs/per-request">Per-request tools</a>.</p>
    <h2 id="workflow">Compose a workflow in one call</h2>
    <CodeBlock language="javascript" filename="execute_browser program" code={`const page = browser.open({});
browser.navigate({ sessionId: page.id, url: "https://example.com" });
const observation = browser.observe({ sessionId: page.id });
browser.screenshot({ sessionId: page.id });
observation;`} />
    <p>Registered functions resolve automatically; <code>await</code> is optional. Use <code>fns(&quot;browser&quot;)</code> and <code>describe(&quot;browser__interact&quot;)</code> to discover schemas. Branch, inspect and act in the same program. The interpreter has no ambient host filesystem, imports or network access. Page evaluation is a separate adapter grant.</p>
    <p>The newest screenshot reaches the next model iteration as native image content after the tool results. It is transient and bounded; image bytes stay out of script output, saved conversation history and runtime-context telemetry. Visual reasoning still requires a model turn. A failed script may already have changed the external resource, so it is not automatically replayed.</p>
    <p>To judge a page without reading it, wrap the adapter with <code>withClassifier(adapter, &#123; classifier: jev() &#125;)</code> from <a href="/docs/classifier#browser">glove-classifier</a>. The added <code>browser.judge(&#123; sessionId, questions &#125;)</code> observes the page and returns only typed answers. Questions like &ldquo;is this a login wall?&rdquo; or &ldquo;did checkout succeed?&rdquo; get answered without the DOM entering context.</p>
    <h2 id="kuiper">Kuiper&apos;s browsers and sandboxes</h2>
    <CodeBlock language="bash" code="pnpm add glove-execution @kuiper-sh/sdk playwright-core" />
    <CodeBlock language="typescript" filename="Agent setup" code={`import { Kuiper } from "@kuiper-sh/sdk";
import { kuiperBrowser, kuiperSandbox } from "glove-execution/kuiper";

const kuiper = new Kuiper({ apiKey: process.env.GATEWAY_KEY }); // a gateway key (kgw_…)
const browser = mountBrowser(agent, { adapter: kuiperBrowser({
  browsers: kuiper.browsers,
  session: { persistProfile: true },                  // Kuiper's own session options; never the model's
  guard: ({ url, method }) => method === "GET" || allowed.includes(url.host),
  onHandOff: ({ url }) => sendToThePerson(url),       // the live view, for a sign-in or a CAPTCHA
}) });
const sandbox = mountSandbox(agent, { adapter: kuiperSandbox({ sandboxes: kuiper.sandboxes, sandbox: { image: "kuiper/coding" } }) });`} />
    <ul>
      <li><strong>A real Chrome per session,</strong> driven over CDP with Playwright: <code>open</code>, <code>navigate</code>, <code>observe</code> (the accessibility tree or the text), <code>interact</code> on role, label or text targets, <code>screenshot</code>, <code>close</code>.</li>
      <li><strong><code>guard</code></strong> sees every HTTP request the browser makes while the agent is connected, before it leaves: pages and popups, each redirect, form posts, what scripts and workers fetch; and the WebSockets of the pages it loads. A blocked page load fails with <code>blocked</code>. A browser the guard can&apos;t be put in place for can&apos;t be used (<code>unguarded</code>). Chrome&apos;s DevTools can&apos;t stop a worker&apos;s WebSocket, a page&apos;s speculative prefetches, WebRTC or WebTransport, so limit the browser&apos;s network too when a host must stay out of reach.</li>
      <li><strong><code>handOff</code></strong> sends Kuiper&apos;s interactive live view to your host code, never to the model, and keeps the agent off that browser for the rest of the run.</li>
      <li><strong>Sessions outlive the process.</strong> Save <code>resourceIds()</code> and grant them to the next run with <code>sessionIds</code>. <code>cleanup</code> releases them (the default), hibernates them, or keeps them for a person in the live view; connecting resumes a hibernated one.</li>
      <li><strong>Sandboxes</strong> are Kuiper&apos;s remote computers from ready-made images. A hibernated one resumes before anything runs in it.</li>
    </ul>
    <h2 id="cdp">Any other Chrome</h2>
    <p><code>cdpBrowser</code> drives any Chrome that speaks the DevTools Protocol, such as one your application starts on its own machine. You say where browsers come from; the operations and the <code>guard</code> are those of <code>kuiperBrowser</code>, which is one such source.</p>
    <CodeBlock language="typescript" filename="Agent setup" code={`import { cdpBrowser, type CdpSessionSource } from "glove-execution/cdp";

const sessions: CdpSessionSource = {
  open: () => host.call("browser.open"),                 // → { id, websocketUrl }
  get: (id) => host.call("browser.get", { id }),         // one opened earlier → { id, websocketUrl, ended? }
  release: (id) => host.call("browser.release", { id }), // for good
  settle: async () => {},                                // still open at the end: keep it for the next run
};

const browser = mountBrowser(agent, { adapter: cdpBrowser({
  sessions,
  sessionIds: saved,                                     // from the last run's browser.resourceIds()
  guard: ({ url }) => allowed.includes(url.host),
}) });`} />
    <p>Without <code>settle</code>, a browser the run still holds at the end is released. A source can also pass a browser to a person for a sign-in or a CAPTCHA (<code>handOff</code>).</p>
    <h2 id="foundry">Let Foundry own one Station</h2>
    <CodeBlock language="typescript" filename="foundry.application.ts" code={`import { defineApplication } from "glove-foundry";
import { stationDaemon } from "glove-foundry/station";

export default defineApplication({
  name: "Assistant",
  daemon: stationDaemon({
    stationId: "assistant",
    resources: createResources, // application factory: { browser, sandbox }
    onReady: savePrivateConnection,
  }),
});`} />
    <p>The application supplies the factory and private connection storage. Foundry invokes the factory once inside its managed Station daemon and owns startup and shutdown. The same Station runs agent jobs and resource APIs. Omit this option for jobs only, or return only the provider you need. Agent definitions continue to mount explicitly with per-run grants.</p>
    <p><code>onReady</code> receives a private operator connection, never a value to put in model context or frontend code. Station 3's operator API requires admin scope. Provider credentials remain in the resource adapters. Programmatic runtime setup supplies <code>applicationFilePath</code> so the daemon can load the application itself.</p>
    <h2 id="lifetimes">Choose lifetimes in the application</h2>
    <p>Browser pages, browser profiles, sandbox files, services, script bindings and conversation memory have different lifetimes. Retaining a scope does not keep its daemon alive. Persisted files and profiles depend on provider adapters; unfinished task tracking depends on the application's memory and prompting choices. Conversation-scoped memory remains the default.</p>
    <p>Foundry requires Node 22+; Operator's SQLite memory needs Node 22.13+. Managed execution is local and stops with Foundry. The queue is in memory unless the application gives it a <a href="/foundry/docs/persistence#run-queue"><code>runQueue</code></a> that lasts; durable Foundry activations can be reconstructed, but an interrupted live process is not restored.</p>
    <p>Continue with the <a href="/foundry/docs/browser-and-sandbox">illustrated Operator walkthrough</a>, <a href="https://github.com/porkytheblack/glove/blob/main/packages/glove-execution/README.md">adapter and lifecycle reference</a>, or <a href="/blog/agents-with-browsers-and-sandboxes">design story</a>.</p>
  </article>;
}
