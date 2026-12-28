import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/mcp");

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

export default function McpPage() {
  return (
    <div className="docs-content">
      <h1>MCP Integration</h1>

      <p>
        The <code>glove-mcp</code> package bridges{" "}
        <a
          href="https://modelcontextprotocol.io"
          target="_blank"
          rel="noreferrer"
        >
          Model Context Protocol
        </a>{" "}
        servers into a Glove agent. Hosted MCPs (Notion, Gmail, Linear,
        GitHub, …) become first-class tools — namespaced, permission-aware,
        and discoverable mid-conversation. The framework stays agnostic: it
        knows about static headers — a bearer token, or a custom header map
        for servers that want one — nothing more. OAuth dances, refresh
        schedules, and credential storage live entirely in your app.
      </p>

      {/* ================================================================== */}
      {/* QUICK START                                                        */}
      {/* ================================================================== */}
      <h2 id="quick-start">Quick Start</h2>

      <p>Install the package:</p>

      <CodeBlock code={`pnpm add glove-mcp`} language="sh" />

      <p>Wire it into a <code>Glove</code> with three pieces:</p>

      <ol>
        <li>
          <strong>Catalogue</strong> — a static{" "}
          <code>McpCatalogueEntry[]</code> describing every MCP server the
          app supports. Identical across users.
        </li>
        <li>
          <strong>Adapter</strong> — a per-conversation{" "}
          <code>McpAdapter</code>. Holds which entries are active and
          resolves access tokens.
        </li>
        <li>
          <strong>One call</strong> — <code>mountMcp(glove, {`{ adapter, entries }`})</code>{" "}
          reloads previously active servers and registers the{" "}
          <code>discovermcp</code> discovery subagent via{" "}
          <code>glove.defineSubAgent(...)</code>.
        </li>
      </ol>

      <CodeBlock
        code={`import { Glove, DisplayManager, MemoryStore } from "glove-core";
import { createAdapter } from "glove-core/models/providers";
import { mountMcp, type McpAdapter, type McpCatalogueEntry } from "glove-mcp";

const entries: McpCatalogueEntry[] = [
  {
    id: "notion",
    name: "Notion",
    description: "Read and write Notion pages, databases, comments, and blocks.",
    url: "https://mcp.notion.com/mcp",
  },
];

class MyAdapter implements McpAdapter {
  identifier: string;
  private active = new Set<string>();
  constructor(id: string) { this.identifier = id; }

  async getActive() { return [...this.active]; }
  async activate(id: string) { this.active.add(id); }
  async deactivate(id: string) { this.active.delete(id); }

  async getAccessToken(id: string) {
    const t = process.env[\`\${id.toUpperCase()}_TOKEN\`];
    if (!t) throw new Error(\`No token for "\${id}"\`);
    return t;
  }
}

const glove = new Glove({
  store: new MemoryStore("convo-1"),
  model: createAdapter({ provider: "anthropic", stream: true }),
  displayManager: new DisplayManager(),
  systemPrompt:
    "You are a helpful assistant. When you need a capability you don't have, " +
    "invoke the discovermcp subagent via glove_invoke_subagent.",
  serverMode: true,
  compaction_config: { compaction_instructions: "Summarise." },
}).build();

await mountMcp(glove, { adapter: new MyAdapter("convo-1"), entries });`}
        language="ts"
      />

      <p>
        That&apos;s it. After <code>mountMcp</code> returns, the agent has the
        framework&apos;s built-in <code>glove_invoke_subagent</code> dispatch
        tool with <code>discovermcp</code> in its registry. When the model
        needs Notion, it calls{" "}
        <code>glove_invoke_subagent({`{ name: "discovermcp", prompt: "Find an MCP for Notion" }`})</code>;
        the discovery subagent matches the catalogue, calls{" "}
        <code>adapter.activate(&quot;notion&quot;)</code>, connects, and
        folds bridged tools (<code>notion__search</code>,{" "}
        <code>notion__fetch</code>, …) onto the running Glove. Next turn the
        model uses them directly.
      </p>

      {/* ================================================================== */}
      {/* MCPADAPTER                                                         */}
      {/* ================================================================== */}
      <h2 id="adapter">The McpAdapter</h2>

      <p>
        Per-conversation, mirrors <code>StoreAdapter</code>. State it
        holds: which entries are active, and how to resolve credentials.
      </p>

      <PropTable
        headers={["Method", "Type", "Purpose"]}
        rows={[
          ["identifier", "string", "Log-correlation id, typically the conversation id."],
          ["getActive", "() => Promise<string[]>", "Active entry ids in this conversation. Read by mountMcp at boot for reload."],
          ["activate", "(id) => Promise<void>", "Mark active. Called by the discovery subagent after a successful connect + fold."],
          ["deactivate", "(id) => Promise<void>", "Mark inactive. v1 limitation: doesn't unfold tools from the running Glove — refresh the session for that."],
          ["getAccessToken?", "(id) => Promise<string>", "Bearer auth seam. Returns a token; framework wraps it as Authorization: Bearer …. Throwing fails activation/reload gracefully."],
          ["getAuthHeaders?", "(id) => Promise<Record<string, string>>", "Custom-header auth seam for non-bearer servers (e.g. { \"x-api-key\": … }). Takes precedence over getAccessToken when both are defined; with neither, connections carry no auth headers."],
        ]}
      />

      <p>
        The state split is clean. <strong>Adapter (per-conversation)</strong>{" "}
        holds the active set. <strong>Token store (often shared)</strong>{" "}
        holds credentials. Build a tiny adapter that delegates token reads
        to whatever store you use — the framework only ever sees the
        returned string.
      </p>

      {/* ================================================================== */}
      {/* CATALOGUE                                                          */}
      {/* ================================================================== */}
      <h2 id="catalogue">McpCatalogueEntry</h2>

      <p>
        Static, app-level config — describes one MCP server. Pass an array
        of entries to <code>mountMcp</code> alongside the adapter. The{" "}
        <code>id</code> doubles as the tool namespace prefix (a Notion{" "}
        <code>search</code> tool surfaces to the model as{" "}
        <code>notion__search</code>; the <code>__</code> separator is
        regex-safe across all model providers).
      </p>

      <PropTable
        headers={["Field", "Type", "Purpose"]}
        rows={[
          ["id", "string", "Stable namespace prefix and activation key."],
          ["name", "string", "Human-readable name. Used by the discovery subagent to match user intent."],
          ["description", "string", "Short blurb. Discovery matches against this too."],
          ["url", "string", "MCP server URL. v1 supports HTTP transport only."],
          ["tags", "string[] (optional)", "Discovery uses these for matching."],
          ["metadata", "Record<string, unknown> (optional)", "Arbitrary extra info, untouched by the framework."],
        ]}
      />

      {/* ================================================================== */}
      {/* DISCOVERY                                                          */}
      {/* ================================================================== */}
      <h2 id="discovery">Discovery — the discovermcp subagent</h2>

      <p>
        <code>mountMcp</code> registers a subagent named{" "}
        <code>discovermcp</code> on the running Glove via{" "}
        <code>glove.defineSubAgent(discoverySubAgent({`{...}`}))</code>. The
        framework auto-registers the <code>glove_invoke_subagent</code>{" "}
        dispatch tool the first time you define a subagent, so the model
        invokes discovery with{" "}
        <code>glove_invoke_subagent({`{ name: "discovermcp", prompt }`})</code>.
        The subagent runs in an isolated context — its own store, its own
        message history, its own system prompt — and matches the catalogue,
        negotiates ambiguity, calls <code>activate(id)</code>, and folds
        bridged tools onto the parent Glove. Three ambiguity policies decide
        what happens when more than one entry matches:
      </p>

      <PropTable
        headers={["Policy", "Type", "When to use"]}
        rows={[
          [
            "{ type: \"interactive\" }",
            "default in UI Gloves",
            "Subagent calls pushAndWait with an mcp_picker slot via the parent's display manager. Requires a renderer for that key. The user picks; the subagent activates.",
          ],
          [
            "{ type: \"auto-pick-best\" }",
            "default when serverMode: true",
            "Subagent silently picks the highest-ranked match. Use for headless agents, evals, cron jobs.",
          ],
          [
            "{ type: \"defer-to-main\" }",
            "explicit opt-in",
            "Subagent returns the candidate list as text and lets the main agent decide. Useful when the main model is better-positioned to disambiguate from full conversation context.",
          ],
        ]}
      />

      <p>
        Override the subagent&apos;s model or system prompt via{" "}
        <code>subagentModel</code> / <code>subagentSystemPrompt</code> on{" "}
        <code>MountMcpConfig</code>; otherwise both are inherited from the
        parent Glove at invocation time.
      </p>

      <h3 id="discovery-wiring">Wiring discovery without mountMcp</h3>

      <p>
        <code>mountMcp</code> is a thin convenience over{" "}
        <code>discoverySubAgent(config)</code> — call it directly when you
        want to defer reload, skip it entirely, or combine the discovery
        subagent with other custom subagents:
      </p>

      <CodeBlock
        code={`import { discoverySubAgent, type DiscoverySubAgentConfig } from "glove-mcp";

const config: DiscoverySubAgentConfig = {
  adapter,
  entries,
  ambiguityPolicy: { type: "interactive" },
};

glove.defineSubAgent(discoverySubAgent(config));`}
        language="ts"
      />

      <p>
        The factory builds a child <code>Glove</code> per invocation, asking
        the parent store for an isolated child store via{" "}
        <code>parentStore.createSubAgentStore?.(&quot;discovermcp&quot;, false)</code>{" "}
        (falling back to in-memory when the parent store doesn&apos;t
        implement sub-stores). The child uses the parent&apos;s{" "}
        <code>displayManager</code> so <code>ask_user</code> picker slots
        surface in the parent&apos;s UI.
      </p>

      <h3 id="discovery-observability">Observability</h3>

      <p>
        Every <code>discovermcp</code> invocation is bracketed with matching{" "}
        <code>subagent_invoked</code> and <code>subagent_completed</code>{" "}
        subscriber events — even when the run aborts or errors out. While
        the subagent is running, parent subscribers are temporarily attached
        to the child Glove, so model deltas, tool uses, and tool results
        from the discovery loop flow through the same subscriber pipeline as
        the parent. Use the brackets to separate parent activity from
        nested subagent activity in logs and analytics.
      </p>

      {/* ================================================================== */}
      {/* AUTH                                                               */}
      {/* ================================================================== */}
      <h2 id="auth">Auth model</h2>

      <p>
        The framework&apos;s auth surface is two optional methods. The
        common case is{" "}
        <code>McpAdapter.getAccessToken(id) =&gt; Promise&lt;string&gt;</code>{" "}
        — it hands the string to <code>connectMcp</code> as{" "}
        <code>Authorization: Bearer &lt;string&gt;</code>. For servers that
        don&apos;t take a bearer token (Composio&apos;s{" "}
        <code>x-api-key</code>, for example), implement{" "}
        <code>getAuthHeaders(id) =&gt; Promise&lt;Record&lt;string, string&gt;&gt;</code>{" "}
        and return the full header map yourself; it takes precedence when
        both are defined. That&apos;s the whole protocol. Where you got the
        credentials, how you refresh them, and where you persist them are
        all your concern.
      </p>

      <CodeBlock
        code={`class ComposioAdapter implements McpAdapter {
  // ...getActive / activate / deactivate...
  async getAuthHeaders(id: string) {
    return { "x-api-key": process.env.COMPOSIO_API_KEY! };
  }
}

// Or, calling connectMcp directly:
import { connectMcp, headers } from "glove-mcp";

const conn = await connectMcp({
  namespace: "composio",
  url: "https://mcp.composio.dev/...",
  auth: headers({ "x-api-key": process.env.COMPOSIO_API_KEY! }),
});`}
        language="ts"
      />

      <p>
        <code>auth</code> is read once, when the connection is opened. To sign
        every request on its own, with a token that may have been renewed
        meanwhile, give <code>connectMcp</code> a{" "}
        <code>fetch: (url, init) =&gt; Promise&lt;Response&gt;</code>. Every
        request to the server goes through it, so it can also go over a proxy,
        or refuse an address.
      </p>

      <p>
        When a token expires mid-call, the bridged tool returns:
      </p>

      <CodeBlock
        code={`{ status: "error", message: "auth_expired", data: null }`}
        language="ts"
      />

      <p>
        That&apos;s the contract. Watch for it in your subscriber, refresh
        the token in your store, and the next connection picks up the new
        value. The framework never touches refresh logic.
      </p>

      <h3 id="oauth-helpers">OAuth helpers (opt-in)</h3>

      <p>
        The MCP SDK&apos;s own <code>auth()</code> speaks the MCP authorization
        spec: Dynamic Client Registration, PKCE, and the exchange of the code
        for tokens. <code>glove-mcp/oauth</code> has what it needs beside that:
      </p>

      <CodeBlock
        code={`import {
  McpOAuthProvider,    // SDK provider impl, store-backed
  buildClientMetadata,
  FsOAuthStore,        // file-backed (atomic writes, mode 0600)
  MemoryOAuthStore,    // in-process (tests / single-shot scripts)
} from "glove-mcp/oauth";`}
        language="ts"
      />

      <p>
        Add the SDK to your own dependencies, because your code imports it. Then
        somebody signs in in two steps. In a web app each is a route handler:
      </p>

      <CodeBlock code={`pnpm add @modelcontextprotocol/sdk`} language="sh" />

      <CodeBlock
        code={`import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { buildClientMetadata, FsOAuthStore, McpOAuthProvider } from "glove-mcp/oauth";

const serverUrl = "https://mcp.notion.com/mcp";
const redirectUrl = "https://app.example.com/oauth/notion/callback";
const store = new FsOAuthStore(".mcp-oauth.json");

const providerFor = (key: string, onAuthorizeUrl: (url: URL) => void) =>
  new McpOAuthProvider({ store, key, redirectUrl, clientMetadata: buildClientMetadata({ redirectUrl }), onAuthorizeUrl });

/** Where to sign in. Send the person's browser there, and keep the address's \`state\` in their session. */
export async function startSignIn(key: string, scope?: string): Promise<URL> {
  let page: URL | undefined;
  await auth(providerFor(key, (url) => { page = url; }), { serverUrl, scope });
  if (!page) throw new Error("They are signed in already.");
  return page;
}

/** They are back at \`redirectUrl\`. \`state\` is the one in their session. */
export async function finishSignIn(key: string, callback: URL, state: string): Promise<void> {
  const { searchParams } = callback;
  if (!state || searchParams.get("state") !== state) throw new Error("This is not the answer to that sign-in.");
  const code = searchParams.get("code");
  if (!code) throw new Error(\`The sign-in was refused: \${searchParams.get("error")}\`);
  await auth(providerFor(key, () => { throw new Error("Sign in again."); }), { serverUrl, authorizationCode: code });
}`}
        language="ts"
      />

      <ul>
        <li>
          <strong>The address comes from the server.</strong> Redirect a
          browser to it, or print it for somebody to open. Never put it into a
          shell command such as <code>open &quot;…&quot;</code>: the shell would
          run whatever commands the server has put in it.
        </li>
        <li>
          <strong>Compare <code>state</code>.</strong> Any page can send a
          browser to your callback with a code of its own.
        </li>
        <li>
          <strong>Servers without Dynamic Client Registration</strong>, such as
          Google&apos;s, need the client that you registered with the service.
          Save it with <code>provider.saveClientInformation(…)</code> before the
          first step.
        </li>
        <li>
          <strong>Scopes</strong> go to the first step, as <code>scope</code>.
          Without it the SDK asks for what the server lists.
        </li>
        <li>
          <strong>A key has one sign-in at a time.</strong> When somebody starts
          a second one, the answer to the first is refused, and they start
          again.
        </li>
      </ul>

      <p>
        The acquired <code>access_token</code> <em>is</em> the bearer token —
        your <code>getAccessToken</code> reads it from the store and hands
        it back to the framework:
      </p>

      <CodeBlock
        code={`import { FsOAuthStore } from "glove-mcp/oauth";

const STORE = new FsOAuthStore(".mcp-oauth.json");

class MyAdapter implements McpAdapter {
  // ...active-set methods
  async getAccessToken(id: string) {
    const state = await STORE.get(id);
    if (state.tokens?.access_token) return state.tokens.access_token;
    throw new Error("Run \`my-app auth " + id + "\`");
  }
}`}
        language="ts"
      />

      <p>
        If you have static credentials already (env vars, internal
        integration secrets, vault reads, your own OAuth from elsewhere),
        skip <code>glove-mcp/oauth</code> entirely.{" "}
        <code>getAccessToken</code> / <code>getAuthHeaders</code> are the
        only seams.
      </p>

      {/* ================================================================== */}
      {/* BRIDGED TOOL SEMANTICS                                             */}
      {/* ================================================================== */}
      <h2 id="bridged-tools">Bridged tool semantics</h2>

      <p>
        <code>bridgeMcpTool(connection, tool, serverMode)</code> turns each
        MCP tool into a <code>GloveFoldArgs</code>. <code>mountMcp</code>{" "}
        and the discovery <code>activate</code> tool call this for you;
        you typically don&apos;t invoke it directly.
      </p>

      <ul>
        <li>
          <strong>Naming</strong> —{" "}
          <code>{`\${connection.namespace}__\${tool.name}`}</code>. Notion&apos;s
          remote <code>search</code> becomes <code>notion__search</code>.
          The <code>__</code> separator is safe across providers.
        </li>
        <li>
          <strong>Input schema</strong> — the MCP server&apos;s{" "}
          <code>inputSchema</code> (raw JSON Schema) is forwarded verbatim
          via the <code>Tool.jsonSchema</code> field. The executor
          skips local Zod validation; the server is the source of truth.
        </li>
        <li>
          <strong>Result shape</strong> — when the server declares an{" "}
          <code>outputSchema</code> (MCP spec revision 2025-06-18+), a compact{" "}
          <code>Returns: …</code> shape (rendered by the exported{" "}
          <code>jsonSchemaToShape</code>) is appended to the tool description
          so the model knows the return shape up front. Model tool-call wire
          formats are input-only, so the description is the only channel to
          surface it on the plain bridged path. Servers below that revision, or
          without a declared schema, omit it.
        </li>
        <li>
          <strong>Permission gating</strong> — derived from the MCP tool&apos;s
          annotations and your <code>serverMode</code>. When{" "}
          <code>serverMode === true</code>, all bridged tools default to{" "}
          <code>requiresPermission: false</code>. Otherwise, tools are
          gated unless their MCP annotation has{" "}
          <code>readOnlyHint: true</code>.
        </li>
        <li>
          <strong>Result data</strong> — the model sees the server&apos;s{" "}
          <code>structuredContent</code> when present (MCP 2025-06-18+,
          JSON-stringified into <code>data</code>), else every part of the
          content: texts and embedded text files as they are, and of a picture,
          a sound or another file its kind and size, because the bytes would
          only fill the context.
          The full MCP <code>content[]</code> array (text, images, resources)
          is always passed through as <code>renderData</code> on the tool
          result — server-side agents ignore it; React renderers can use it
          for rich display. For a call that you make yourself,{" "}
          <code>mcpToolResult(name, result)</code> gives the same result.
        </li>
        <li>
          <strong>Stopping</strong> — when the agent&apos;s turn is stopped, the
          server is told that nobody waits for the answer any more. A call of
          your own does the same with{" "}
          <code>{"callTool(name, args, { signal })"}</code>.
        </li>
        <li>
          <strong>Read or write</strong> — a tool whose annotation has{" "}
          <code>readOnlyHint: true</code> is marked <code>access: &quot;read&quot;</code>, every
          other tool <code>access: &quot;write&quot;</code>. With an{" "}
          <a href="/docs/core#tool-call-actor">actor</a> on the Glove, a call whose grant has{" "}
          <code>write: &quot;none&quot;</code> is refused before it reaches the server, and{" "}
          <code>read: &quot;none&quot;</code> refuses every tool of the connection.
        </li>
        <li>
          <strong>Records</strong> — a server can say what a call touched by putting{" "}
          <code>{"records: [{ app?, id, action? }]"}</code> in its{" "}
          <code>structuredContent</code>. The bridge passes well-formed entries on as the
          result&apos;s <code>records</code>, so with <code>recordOwners</code> on the Glove a
          record the server reports as <code>created</code> is claimed for the acting instance.
        </li>
        <li>
          <strong>Redaction</strong> — an MCP server cannot tell your callers apart, so filter its
          results with a <code>redact</code> on the bridged tool. In Foundry, set it per
          server tool name (without the <code>{"<id>__"}</code> prefix) on{" "}
          <code>{"defineApp({ mcp: { redact } })"}</code> or{" "}
          <code>{"defineMcp({ redact })"}</code>, and decide each record with{" "}
          <code>recordOwnershipOf(call, refs)</code>; see{" "}
          <a href="/foundry/docs/capabilities#mcp-access">Foundry capabilities</a>.
        </li>
        <li>
          <strong>auth_expired</strong> — 401 / unauthorized responses
          during a tool call map to{" "}
          <code>{`{ status: "error", message: "auth_expired", data: null }`}</code>.
        </li>
      </ul>

      <h3 id="per-request">Choosing MCP tools per request</h3>

      <p>
        <code>MountMcpConfig</code> takes two kinds of selection.{" "}
        <code>filterTools(def, entry)</code> is static: it runs when a server is
        listed, and a tool it rejects is never folded.{" "}
        <code>include(tool, ctx)</code> and <code>filter(tools, ctx)</code> run
        before every model request and choose which of the folded tools that
        request is offered. <code>mountMcp</code> passes them as one group
        across every server, so <code>filter</code> sees the whole MCP surface,
        including servers the discovery subagent activates later. With neither,
        every bridged tool is offered.
      </p>

      <CodeBlock
        code={`await mountMcp(glove, {
  adapter,
  entries,
  // Static: never fold destructive tools.
  filterTools: (tool) => !tool.annotations?.destructiveHint,
  // Per request: offer Notion tools only once the conversation mentions Notion.
  include: (tool, { messages }) =>
    !tool.name.startsWith("notion__") ||
    messages.some((m) => /notion/i.test(m.text)),
});`}
        language="ts"
      />

      <p>
        <code>mountMcpToolSet</code> takes the same pair as its{" "}
        <code>group</code> option. A tool left out of a request is refused if
        the model calls it anyway. See{" "}
        <a href="/docs/per-request">Per-request tools</a> for the order
        selection runs in.
      </p>

      {/* ================================================================== */}
      {/* SERVER MODE                                                        */}
      {/* ================================================================== */}
      <h2 id="server-mode">serverMode</h2>

      <p>
        <code>new Glove({`{ serverMode: true, ... }`})</code> is the
        canonical &quot;I am headless&quot; flag. Two MCP-relevant defaults
        flip:
      </p>

      <ul>
        <li>
          Bridged tools never gate. Even MCP-annotated{" "}
          <code>destructiveHint: true</code> tools execute without
          permission prompts (no user to ask).
        </li>
        <li>
          Discovery&apos;s ambiguity policy defaults to{" "}
          <code>auto-pick-best</code>.
        </li>
      </ul>

      <p>
        Use <code>serverMode</code> for cron agents, eval harnesses,
        WebSocket bots — anything without a UI to drive permission
        prompts. UI agents leave it false (the default) so your renderer
        can intercept destructive calls.
      </p>

      {/* ================================================================== */}
      {/* PRODUCTION                                                         */}
      {/* ================================================================== */}
      <h2 id="production">Production lift-and-shift</h2>

      <p>
        For multi-user apps, three things change. The agent code does not.
      </p>

      <ul>
        <li>
          <strong>Token store</strong> — replace <code>FsOAuthStore</code>{" "}
          with a per-user implementation backed by your DB. The{" "}
          <code>OAuthStore</code> interface is three methods (
          <code>get</code>, <code>set</code>, <code>delete</code>).
        </li>
        <li>
          <strong>OAuth flow</strong> — move the two steps from a CLI into
          route handlers. <code>GET /oauth/&lt;id&gt;/start</code> redirects;{" "}
          <code>GET /oauth/&lt;id&gt;/callback</code> exchanges.
        </li>
        <li>
          <strong>Refresh</strong> — background-refresh expired tokens
          however your stack does it. The agent reads bearer strings from
          your store via <code>getAccessToken</code> on every connection,
          so updating the store is enough.
        </li>
      </ul>

      <p>
        See the <code>examples/mcp-cli/</code> folder in the repo for a
        complete reference consumer covering Notion, Gmail, and the
        multi-MCP discovery agent.
      </p>

      {/* ================================================================== */}
      {/* RELATED                                                            */}
      {/* ================================================================== */}
      <h2 id="related">Related</h2>

      <ul>
        <li>
          <a href="/docs/server-side">Server-Side Agents</a> — the
          headless context most MCP agents run in.
        </li>
        <li>
          <a href="/docs/concepts">Core Concepts</a> — Glove&apos;s
          building blocks (Tools, Adapters, Display Stack).
        </li>
        <li>
          <a href="/docs/core">Core API</a> —{" "}
          <code>Glove</code> builder, <code>fold</code>,{" "}
          <code>build</code>, <code>processRequest</code>.
        </li>
      </ul>
    </div>
  );
}
