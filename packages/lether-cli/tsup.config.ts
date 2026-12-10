import { defineConfig } from "tsup";

export default defineConfig({
  removeNodeProtocol: false,
  entry: ["src/index.ts", "src/main.ts"],
  format: ["esm"],
  dts: { entry: ["src/index.ts"] },
  target: "es2022",
  clean: true,
  outDir: "dist",
});
