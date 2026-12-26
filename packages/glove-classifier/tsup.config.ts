import { defineConfig } from "tsup";

export default defineConfig({
  removeNodeProtocol: false,
  entry: [
    "src/index.ts",
    "src/typesafe.ts",
    "src/systemone.ts",
    "src/open-models.ts",
    "src/label-scorer.ts",
    "src/llm.ts",
    "src/cascade.ts",
    "src/tools.ts",
    "src/mount.ts",
    "src/fns.ts",
    "src/browser.ts",
    "src/env.ts",
    "src/foundry.ts",
    "src/approvals.ts",
  ],
  format: ["esm"],
  dts: true,
  target: "es2022",
  clean: true,
  splitting: true,
  outDir: "dist",
  external: ["glove-core", "zod", "effect", "glove-working-environment"],
});
