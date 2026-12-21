import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  server: { port: 4150 },
  // Each task runs in its own worktree, so several can be at work at once,
  // across projects and within one.
  execution: { pollIntervalMs: 50, maxConcurrent: 4 },
});
