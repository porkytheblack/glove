# glove-mcp examples

Server-side CLIs that exercise `glove-mcp`. Notion + Gmail use the MCP
authorization spec OAuth path against hosted MCP servers; Linear works via
the multi-MCP discovery CLI.

| Command                      | File                  | What it does |
|------------------------------|-----------------------|--------------|
| `pnpm mcp:notion-mcp-auth`   | `notion-mcp-auth.ts`  | **Recommended.** Runs the MCP authorization spec OAuth flow against `https://mcp.notion.com/mcp` — Dynamic Client Registration + PKCE. No client id/secret needed. Same path Claude Code uses. |
| `pnpm mcp:notion`            | `notion-agent.ts`     | Focused Notion agent. Defaults to `mcp.notion.com`. Reads bearer tokens from `.mcp-oauth.json`. |
| `pnpm mcp:cli`               | `index.ts`            | Multi-MCP agent with `discovermcp` discovery subagent. |
| `pnpm mcp:notion-auth`       | `notion-auth.ts`      | **Alternative path.** api.notion.com OAuth (Public integration). For pairing with self-hosted `notion-mcp-server`. |
| `pnpm mcp:notion-server`     | `notion-server.ts`    | **Alternative path.** Spawns `@notionhq/notion-mcp-server` behind `mcp-proxy` for the self-hosted setup. |
| `pnpm mcp:gmail-auth`        | `gmail-mcp-auth.ts`   | OAuth flow for Gmail's hosted MCP at `gmailmcp.googleapis.com/mcp/v1`. Requires manually-registered Google Cloud OAuth client (Gmail's MCP doesn't support DCR). |
| `pnpm mcp:gmail`             | `gmail-agent.ts`      | Focused Gmail agent — search, read, label, draft. Pre-activates Gmail at startup. |

**Auth model.** The framework's only auth seam is `McpAdapter.getAccessToken(id)` — a function that returns a bearer-token string. How you get and refresh that token is entirely your concern. The `glove-mcp/oauth` subpath has a provider for the MCP SDK's `auth()` (`McpOAuthProvider`) and two token stores (`FsOAuthStore`, `MemoryOAuthStore`) — the auth CLIs in this folder use them as a reference implementation. In production, swap the store for your DB and run the OAuth dance from a route handler instead of a CLI; the adapter still just reads `state.tokens.access_token` from wherever you persisted it.

When a token expires mid-conversation the bridged tool returns `{ status: "error", message: "auth_expired" }`. React in your app — refresh, write the new token to your store, the next call uses it. The framework never touches refresh logic.

Bare-minimum auth flow, from a terminal:

```ts
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { buildClientMetadata, FsOAuthStore, McpOAuthProvider } from "glove-mcp/oauth";
import { listenForSignIn } from "./lib/sign-in";

const serverUrl = "https://mcp.notion.com/mcp";
const redirectUrl = "http://localhost:53683/callback";

const signIn = await listenForSignIn(53683, redirectUrl);
const provider = new McpOAuthProvider({
  store: new FsOAuthStore(".mcp-oauth.json"),
  key: "notion",
  redirectUrl,
  clientMetadata: buildClientMetadata({ redirectUrl }),
  onAuthorizeUrl: (address) => signIn.show(address),
});
try {
  // Nobody has to sign in when the tokens in the store could be renewed.
  if ((await auth(provider, { serverUrl })) === "REDIRECT") {
    await auth(provider, { serverUrl, authorizationCode: await signIn.code });
  }
} finally {
  signIn.close();
}
```

[`lib/sign-in.ts`](lib/sign-in.ts) shows the address and waits on localhost for the answer to it. It doesn't open the browser itself, because the address comes from the server: a shell that is given it would run whatever commands are in it.

Servers that don't support DCR (e.g. Google) need the client you registered with them. `gmail-mcp-auth.ts` saves it with `provider.saveClientInformation(…)` before the first `auth()`.

Bare-minimum adapter:

```ts
import { FsOAuthStore } from "glove-mcp/oauth";
import type { McpAdapter } from "glove-mcp";

const STORE = new FsOAuthStore(".mcp-oauth.json");

class MyAdapter implements McpAdapter {
  identifier: string;
  private active = new Set<string>();
  constructor(id: string) { this.identifier = id; }

  async getActive() { return [...this.active]; }
  async activate(id: string) { this.active.add(id); }
  async deactivate(id: string) { this.active.delete(id); }

  async getAccessToken(id: string) {
    const state = await STORE.get(id);
    if (state.tokens?.access_token) return state.tokens.access_token;
    throw new Error(`No token for "${id}". Run \`my-app auth ${id}\`.`);
  }
}
```

That's the whole shape. Persistence is whatever store you give it; refresh is your app's problem. Full reference consumer code lives in this folder.

---

## Quick start (the path that "just works")

```sh
cp examples/mcp-cli/.env.example examples/mcp-cli/.env
# fill in OPENROUTER_API_KEY (no Notion config needed for this path)
pnpm install
pnpm mcp:notion-mcp-auth          # one-time OAuth dance
pnpm mcp:notion                   # chat with Notion
```

That's it. Workspace-level access, no Public-integration setup, no page-sharing dance. The first command shows the address of Notion's MCP consent screen. Open it, pick a workspace, and a token is persisted to `.mcp-oauth.json`.

---

## Two auth paths, side by side

| | **MCP-spec OAuth (recommended)** | **api.notion.com OAuth (alternative)** |
|---|---|---|
| Setup | None — DCR registers the client dynamically. | Create a Public integration, copy client id + secret into `.env`. |
| Server target | `mcp.notion.com/mcp` (Notion's hosted MCP). | `localhost:3030/mcp` (you run `mcp-proxy` + `notion-mcp-server`). |
| Access scope | Workspace-level — what your Notion account can see. | Page-by-page — only what you grant the integration during consent. |
| Database creation, fresh pages | ✓ Just works. | ✗ Needs an existing parent page shared with the integration. |
| Auth file | `.mcp-oauth.json` | `.notion-token.json` |
| Run with | `pnpm mcp:notion-mcp-auth` then `pnpm mcp:notion` | `pnpm mcp:notion-auth` + `pnpm mcp:notion-server` (background) + `pnpm mcp:notion` |
| Matches | Claude Code, Cursor's Notion MCP. | Self-hosted setups, internal integrations. |

The adapter checks `.mcp-oauth.json` first (where `pnpm mcp:notion-mcp-auth` puts tokens) and falls back to env vars / `.notion-token.json` if not present. Same `getAccessToken` returns a bearer string in both cases — the framework doesn't care which store it came from.

---

## How the MCP OAuth flow actually runs (notion-mcp-auth.ts)

```
pnpm mcp:notion-mcp-auth
   │
   ▼
1. Local server listens on http://localhost:53683/callback
   │
   ▼
2. auth(provider, { serverUrl })
        │
        ├─► SDK fetches mcp.notion.com/.well-known/oauth-authorization-server
        ├─► SDK POSTs to the registration endpoint (DCR) → saveClientInformation()
        ├─► SDK generates PKCE verifier               → saveCodeVerifier()
        └─► SDK builds authorize URL                  → onAuthorizeUrl()
                │
                ▼ we show it in the terminal
   │
   ▼
3. User opens it and grants → Notion redirects to /callback?code=...&state=...
   │                          (another `state` than ours is turned away)
   ▼
4. auth(provider, { serverUrl, authorizationCode })
        │
        ├─► SDK loads saved client info + code verifier
        ├─► SDK POSTs to the token endpoint
        └─► SDK calls saveTokens(tokens)
   │
   ▼
5. connectMcp with the token, listTools() works
   │
   ▼
6. Print success, exit
```

`McpOAuthProvider` is just persistence, and `FsOAuthStore` is where it goes (atomic write, mode 0600).

---

## Gmail setup

Gmail's hosted MCP server (`https://gmailmcp.googleapis.com/mcp/v1`) is OAuth-protected like Notion's, but with one big difference: **no Dynamic Client Registration**. You create an OAuth 2.0 client manually in Google Cloud Console, copy the credentials into `.env`, and the auth CLI pre-seeds them so the SDK skips DCR.

### One-time setup

1. **Pick a Google Cloud project** — <https://console.cloud.google.com/> → either create a new project or pick an existing one.

2. **Enable two APIs** — APIs & Services → Library → search for and **Enable**:
    - **Gmail API** (`gmail.googleapis.com`)
    - **Gmail MCP API** (`gmailmcp.googleapis.com`)

3. **Configure the OAuth consent screen** — APIs & Services → OAuth consent screen.
    - User type: **External** (unless you're on Workspace; **Internal** is fine there).
    - Fill in the basics (app name, support email, developer email).
    - **Data Access** → **Add or remove scopes** → add **both** of:
        - `https://www.googleapis.com/auth/gmail.readonly`
        - `https://www.googleapis.com/auth/gmail.compose`
    - Save and continue.
    - If your app is in **Testing** mode, add yourself as a Test user (Audience tab).

4. **Create the OAuth client** — APIs & Services → Credentials → **Create credentials** → **OAuth client ID**.
    - Application type: **Web application**.
    - Name: anything (e.g. "Glove MCP CLI").
    - Authorized redirect URIs → **Add URI**: `http://localhost:53684/callback`. (Pick a different port via `GMAIL_OAUTH_PORT` if you want — keep it consistent across `.env` and the registered URI.)
    - **Create**. Copy the **Client ID** and **Client secret** from the modal.

5. **Drop the credentials into `.env`**:

    ```env
    GMAIL_OAUTH_CLIENT_ID=12345-abc.apps.googleusercontent.com
    GMAIL_OAUTH_CLIENT_SECRET=GOCSPX-...
    ```

6. **Run the auth flow**:

    ```sh
    pnpm mcp:gmail-auth
    ```

    Browser opens → Google's consent screen → pick the scopes → grant. The CLI prints success and writes tokens to `.mcp-oauth.json` (under the `"gmail"` key, alongside Notion's).

7. **Run the agent**:

    ```sh
    pnpm mcp:gmail
    ```

    The agent connects to `gmailmcp.googleapis.com/mcp/v1`, runs a preflight `listTools` (expect ~10 tools — `create_draft`, `create_label`, `get_thread`, `label_message`, `label_thread`, `list_drafts`, `list_labels`, `search_threads`, `unlabel_message`, `unlabel_thread`), and drops you into the REPL.

### What the Gmail agent can and can't do

The available scopes are **readonly + compose** — that means:

- ✅ Search and read emails / threads
- ✅ List, apply, and remove labels
- ✅ Create drafts (and let you review/send manually)
- ❌ **Cannot send mail directly.** Add `gmail.send` scope yourself if you need this — the system prompt is conservative on this point.

The discovery CLI (`pnpm mcp:cli`) also picks Gmail up from the catalogue, so a query like *"check if I have any emails from <x>"* will activate Gmail and use those tools automatically. Same auth flow — `mcp:gmail-auth` writes tokens that both CLIs read.

### Troubleshooting Gmail

- **`Gmail MCP API has not been used in project ...`** — you didn't enable `gmailmcp.googleapis.com`. Library → search "Gmail MCP API" → Enable.
- **`Error 400: redirect_uri_mismatch`** — the URI in your Google OAuth client must match what the CLI sends, character-for-character. The CLI prints `Redirect URI: http://localhost:53684/callback`; that exact string must be in **Authorized redirect URIs**.
- **`Error 403: access_denied`** — you're not a Test user and the consent screen is in Testing mode. Add yourself, or publish to Production (subject to Google's verification process if you use sensitive scopes).
- **`invalid_client`** — `GMAIL_OAUTH_CLIENT_SECRET` got copied wrong (whitespace, partial paste). Re-copy from the modal — the secret is shown again under Credentials → click the client.
- **Empty tool list** — auth succeeded but the Gmail MCP API isn't enabled. Check step 2.

---

## Production lift-and-shift

For a multi-user app:

- Replace `FsOAuthStore` with a per-user `OAuthStore` implementation backed by your DB. The interface is three methods (`get`, `set`, `delete`).
- Move the OAuth flow from a CLI into route handlers — `GET /oauth/<id>/start` makes the first call to `auth()` and redirects, `GET /oauth/<id>/callback` compares `state` and makes the second.
- Background-refresh expired tokens however your stack does it; the agent reads bearer strings from your store via `getAccessToken`.
- The agent code in `notion-agent.ts` doesn't change — `McpAdapter.getAccessToken` is the only seam.

---

## Self-hosted alternative (the old path)

Use this when:

- You don't trust Notion's hosted MCP server.
- You need internal-integration token semantics.
- You want fine-grained per-page access via Notion's connection model.

Setup:

1. Notion → integrations → New → **Public** (or **Internal** for token-only).
2. For Public: redirect URI `http://localhost:53682/callback`, copy client id/secret into `.env` (`NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET`).
3. For Internal: copy the secret into `.env` as `NOTION_TOKEN`, share pages with the integration.
4. Then:

   ```sh
   # Public-integration path:
   pnpm mcp:notion-auth
   # In one terminal:
   pnpm mcp:notion-server
   # In another:
   NOTION_MCP_URL=http://localhost:3030/mcp pnpm mcp:notion
   ```

The agent uses `getAccessToken` + bearer in this mode (since `.mcp-oauth.json` has no entry for `notion`).

---

## Troubleshooting

> **`invalid_token` from `mcp.notion.com` even though `mcp:notion-status` works** — your local `glove-mcp/dist` is stale. The `pnpm mcp:*` scripts all run `pnpm mcp:build` first to prevent this; if you're invoking `tsx` directly, run `pnpm mcp:build` (or `pnpm --filter glove-mcp build`) yourself. `dist/` is gitignored, so `git pull` doesn't update the compiled output.



- **`Failed to connect... 401 Unauthorized`** against `mcp.notion.com` — your `.mcp-oauth.json` is stale or missing. Run `pnpm mcp:notion-mcp-auth` to refresh.
- **`MCP OAuth session for "notion" needs re-authorization`** — token expired and refresh failed. `pnpm mcp:notion-mcp-auth`.
- **`Discovery / registration failed`** during `mcp:notion-mcp-auth` — the URL doesn't expose MCP-spec OAuth metadata. Make sure `NOTION_MCP_URL` (if set) really is an MCP server, not the bare Notion API.
- **Want to switch back to self-hosted** — set `NOTION_MCP_URL=http://localhost:3030/mcp` in `.env`, run `pnpm mcp:notion-server`, and the bearer path activates automatically.
- **`Authorization failed: redirect_uri_mismatch`** during `mcp:notion-auth` (the api.notion.com path) — Notion's integration must have the literal `http://localhost:53682/callback` (with the path) saved in **Redirect URIs**. The chip-input doesn't auto-save — click **Save** at the bottom of the page.
- **Tool name confusion** — bridged tools are namespaced. A Notion `search` tool shows up to the model as `notion__search`. The `__` separator is regex-safe across all model providers.

---

## Linear

Linear's hosted MCP at `https://mcp.linear.app/mcp` should work the same way as Notion's — clone `notion-mcp-auth.ts`, point it at Linear, key the saved tokens by `"linear"`. The discovery CLI's adapter will pick it up automatically.

For a quick personal-use bypass: drop a personal API key from <https://linear.app/settings/api> in `.env`:

```env
LINEAR_TOKEN=lin_api_...
```

The agent's `getAccessToken` returns it as a bearer token.
