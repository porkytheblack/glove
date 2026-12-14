/**
 * Semantic code intelligence: an in-process TypeScript provider, a pool of
 * language servers, one provider that routes between them, and diagnostics
 * on edit as a Lether extension.
 */
export { createTypeScriptProvider, loadTypeScript, TYPESCRIPT_EXTENSIONS, type TypeScriptProvider, type TypeScriptProviderOptions } from "./typescript.js";
export { createLspPool, resolveServer, KNOWN_SERVERS, type LspPool, type LspPoolOptions, type LspServerSpec, type LspServerStatus } from "./pool.js";
export { createSemanticProvider, type ComposedProvider, type SemanticProviderOptions } from "./compose.js";
export { diagnosticsExtension, describeChange, type DiagnosticsExtensionOptions } from "./diagnostics.js";
export { columnToUtf16, utf16ToColumn, toUri, fromUri, OutsideRootError } from "./paths.js";
