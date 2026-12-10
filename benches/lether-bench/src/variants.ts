import { codeExtension, replExtension } from "lether";
import type { Variant } from "./types.js";

export const baseline: Variant = {
  name: "baseline",
  description: "Lether's core tools only: read, write, edit, glob, grep, shell, tasks, verify, message, ask, agent.",
  extensions: () => [],
};

export const full: Variant = {
  name: "full",
  description: "Core tools plus codeExtension() (project card, structural index, `code` tool) and replExtension() (`execute_js`).",
  extensions: () => [codeExtension(), replExtension()],
};

/**
 * Everything Lether assembles that runs offline, through `assemble()` itself
 * with an empty home: the project's settings, hooks and instructions; the
 * workbench; the code tool with language services (Lether's own TypeScript
 * service, plus any language server found outside the project); edit
 * diagnostics; skills, command and agent files (the compat layer); the
 * project's MCP servers (`.mcp.json`, approved because the bench trusts its
 * fixture); `execute_js` with its `code` group and a group per MCP server;
 * child threads, which are core. Not persisted (one run, nothing to resume)
 * and not watching the checkout (nothing but the agent changes it).
 */
export const everything: Variant = {
  name: "everything",
  description: "assemble() with an empty home and a trusted fixture: core tools, code tool with language services and diagnostics, execute_js with code and MCP groups, skills and agent files, the project's MCP servers.",
  extensions: () => [],
  assemble: { semantic: true },
};

export const VARIANTS: Readonly<Record<string, Variant>> = { baseline, full, everything };
