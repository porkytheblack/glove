import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts", formats: "src/formats.ts", templates: "src/templates/index.ts",
    http: "src/http.ts", page: "src/page.ts", node: "src/node.ts", file: "src/file.ts",
    client: "src/client/index.ts",
  },
  format: ["esm"],
  dts: true,
  target: "es2022",
  clean: true,
  splitting: true,
  removeNodeProtocol: false,
  external: ["glove-core", "yaml", "zod"],
});
