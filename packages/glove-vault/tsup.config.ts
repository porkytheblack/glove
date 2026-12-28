import { defineConfig } from "tsup";

const entries = ["src/index.ts", "src/keyholder.ts", "src/executor.ts", "src/file.ts", "src/http.ts"];

export default defineConfig({
  // `startExecutor` starts the last one by its path. It has to lie next to the rest under this name.
  entry: [...entries, "src/executor-child.ts"],
  format: ["esm"],
  dts: { entry: entries },
  target: "es2022",
  clean: true,
  splitting: true,
  removeNodeProtocol: false,
  external: ["glove-core", "zod"],
});
