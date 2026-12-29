import { defineConfig } from "tsup";

export default defineConfig({
  // Keep `node:` on builtin imports: a bare name can resolve from node_modules.
  removeNodeProtocol: false,
  entry: ["src/index.ts"],
  format: ["esm"],
  dts: true,
  target: "es2022",
  clean: true,
  outDir: "dist",
  external: ["@anthropic-ai/claude-agent-sdk", "@modelcontextprotocol/sdk", "glove-core"],
});
