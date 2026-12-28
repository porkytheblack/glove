// Subpath barrel: `import { ... } from "glove-mcp/oauth"`.
//
// What an application needs beside the SDK's `auth()` to have somebody sign in
// at an MCP server: a provider that keeps its state in a store, and two stores.

export {
  emptyOAuthState,
  FsOAuthStore,
  MemoryOAuthStore,
  type OAuthProviderState,
  type OAuthStore,
} from "./oauth-store";

export {
  buildClientMetadata,
  MCP_DEFAULT_CLIENT_INFO,
  McpOAuthProvider,
  type BuildClientMetadataOptions,
  type McpOAuthProviderOptions,
} from "./oauth-provider";

// Re-exported from the SDK so consumers don't need a direct dependency on it
// just to type their providers / tokens.
export type {
  OAuthClientInformation,
  OAuthClientInformationFull,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
