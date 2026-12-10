import { defineConfig } from "tsup";

export default defineConfig({
  removeNodeProtocol: false,
  // The Foundry agent file is its own entry: Foundry discovers it by path and loads it in each run's process.
  entry: {
    index: "src/index.ts",
    main: "src/main.ts",
    client: "src/client.ts",
    "foundry/agents/lether/agent": "src/foundry/agents/lether/agent.ts",
  },
  format: ["esm"],
  dts: { entry: { index: "src/index.ts", client: "src/client.ts" } },
  target: "es2022",
  clean: true,
  outDir: "dist",
});
