// The tools this executor can run: the two that come with it, and the ones
// whose handler modules the application named at start. The agent can't name
// a module, only a tool.

import { HTTP_MARKS, HTTP_TOOL, SIGN_MARKS, SIGN_TOOL } from "../builtin.js";
import { VaultError } from "../errors.js";
import type { VaultToolHandler } from "../handler.js";
import type { ChildConfig } from "./config.js";
import type { LoadedTool } from "./engine.js";

export async function loadTools(tools: ChildConfig["tools"]): Promise<ReadonlyMap<string, LoadedTool>> {
  const loaded = new Map<string, LoadedTool>([
    [HTTP_TOOL, { name: HTTP_TOOL, marks: HTTP_MARKS, run: "http" }],
    [SIGN_TOOL, { name: SIGN_TOOL, marks: SIGN_MARKS, run: "sign" }],
  ]);
  for (const { name, marks, module, server } of tools) {
    if (loaded.has(name)) throw new VaultError("not_set_up", `Two tools are called "${name}".`);
    loaded.set(name, { name, marks, run: await loadHandler(name, module), ...(server ? { server } : {}) });
  }
  return loaded;
}

async function loadHandler(name: string, module: string): Promise<VaultToolHandler> {
  let loaded: { readonly default?: unknown };
  try {
    loaded = await import(module) as { readonly default?: unknown };
  } catch (error) {
    const { code, resource, message } = error as { code?: string; resource?: string; message?: string };
    const why = code === "ERR_ACCESS_DENIED"
      ? `It needs to read ${resource || "a file"} and may not. Add that file or its folder to "read".`
      : String(message ?? code ?? "").slice(0, 500);
    throw new VaultError("not_set_up", `The handler of "${name}" can't be loaded. ${why}`);
  }
  if (typeof loaded.default !== "function") throw new VaultError("not_set_up", `The handler of "${name}" must be the default export of its module, and a function.`);
  return loaded.default as VaultToolHandler;
}
