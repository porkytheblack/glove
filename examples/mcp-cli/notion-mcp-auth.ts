import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, ".env") });

import { stdout as output } from "node:process";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { bearer, connectMcp } from "glove-mcp";
import { buildClientMetadata, FsOAuthStore, McpOAuthProvider } from "glove-mcp/oauth";

import { listenForSignIn } from "./lib/sign-in";

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MCP-spec OAuth flow against https://mcp.notion.com/mcp.
//
// Notion's MCP supports DCR — no client_id/secret needed. Same path Claude
// Code uses. The SDK's `auth()` speaks the protocol: the first call registers
// a client and says where to sign in, and the second one, with the code that
// comes back from there, gets the tokens.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const STORE_PATH = join(__dirname, ".mcp-oauth.json");
const SERVER_URL = process.env.NOTION_MCP_URL ?? "https://mcp.notion.com/mcp";
const PORT = Number(process.env.NOTION_MCP_OAUTH_PORT ?? "53683");
const REDIRECT_URL =
  process.env.NOTION_MCP_OAUTH_REDIRECT_URI ?? `http://localhost:${PORT}/callback`;

const CLIENT_INFO = { name: "Glove MCP CLI", version: "0.1.0" };

async function main() {
  output.write(
    [
      "",
      "Notion MCP OAuth setup",
      "======================",
      "",
      `  Server:        ${SERVER_URL}`,
      `  Listening on:  http://127.0.0.1:${PORT}`,
      "",
      "Notion's MCP supports Dynamic Client Registration — no client_id or",
      "client_secret needed.",
      "",
    ].join("\n"),
  );

  const signIn = await listenForSignIn(PORT, REDIRECT_URL);
  const provider = new McpOAuthProvider({
    store: new FsOAuthStore(STORE_PATH),
    key: "notion",
    redirectUrl: REDIRECT_URL,
    clientMetadata: buildClientMetadata({ redirectUrl: REDIRECT_URL, clientName: CLIENT_INFO.name }),
    onAuthorizeUrl: (address) => signIn.show(address),
  });

  try {
    // Begin anew, whatever an earlier try left behind.
    await provider.reset();
    await auth(provider, { serverUrl: SERVER_URL });
    const authorizationCode = await signIn.code;
    output.write("Signed in. Getting an access token...\n");
    await auth(provider, { serverUrl: SERVER_URL, authorizationCode });
  } finally {
    signIn.close();
  }

  // Ask the server for something, the way the agent will.
  const { access_token } = (await provider.tokens())!;
  const connection = await connectMcp({
    namespace: "notion",
    url: SERVER_URL,
    auth: bearer(access_token),
    clientInfo: CLIENT_INFO,
  });
  const tools = await connection.listTools().finally(() => connection.close());

  output.write(
    [
      "",
      "✓ Notion MCP OAuth flow complete and verified.",
      "",
      `  Server:    ${SERVER_URL}`,
      `  Tools:     ${tools.length} available`,
      `  Saved to:  examples/mcp-cli/.mcp-oauth.json`,
      "",
      "Next:",
      "  pnpm mcp:notion           # focused Notion agent",
      "  pnpm mcp:cli              # multi-MCP discovery agent",
      "",
    ].join("\n"),
  );
}

main().catch((err) => {
  output.write(`\n${err instanceof Error ? err.message : String(err)}\n\n`);
  process.exit(1);
});
