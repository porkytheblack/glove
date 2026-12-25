import { defineConfig } from "tsup";
export default defineConfig({
  entry: ["src/index.ts", "src/station.ts", "src/kuiper.ts", "src/cdp.ts"], format: ["esm"], dts: true,
  target: "es2022", clean: true, splitting: true, removeNodeProtocol: false,
  external: ["glove-core", "glove-js", "zod", "station-browser-use", "station-client", "station-sandbox", "@kuiper-sh/sdk", "playwright-core"],
});
