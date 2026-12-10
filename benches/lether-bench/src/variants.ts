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

export const VARIANTS: Readonly<Record<string, Variant>> = { baseline, full };
