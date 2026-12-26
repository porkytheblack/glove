import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/file.ts"],
  format: ["esm"],
  dts: true,
  target: "es2022",
  clean: true,
  splitting: true,
  removeNodeProtocol: false,
  external: ["glove-core", "glove-sql", "zod"],
});
