/**
 * The code extension: the project card in every thread's system prompt, the
 * `code` tool, background indexing, and signature-change impact on edits.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { LetherExtension } from "../extension.js";
import type { BriefContribution } from "../threads/brief.js";
import type { Session, SymbolSource } from "../session.js";
import { registerImpactHooks } from "./impact.js";
import { isIndexable } from "./parse.js";
import { renderProjectCard } from "./project-card.js";
import type { SemanticProvider } from "./semantic.js";
import { codeService, existingCodeService, releaseCodeService } from "./service.js";
import { codeTool } from "./tool.js";

export interface CodeExtensionOptions {
  /** Answers definition, references, hover and diagnostics for the files it supports. */
  semantic?: SemanticProvider;
  /** Fill the index in the background from setup. Default true. */
  warm?: boolean;
  /** Put the project card in the system prompt. Default true. */
  card?: boolean;
  /** List callers in an edit's result when it changes an exported signature. Default true. */
  impact?: boolean;
  /** Dispose the semantic provider with the session. Default true. */
  disposeSemantic?: boolean;
}

const GUIDANCE = "The code tool answers structural questions without reading whole files: op=map orients you in a directory, op=outline lists a file's symbols, op=definition, references and hover find a symbol, op=diagnostics reports errors. Use it before grep to find definitions and callers. Answers marked name-based match by spelling, not by type.";

/** How much of a child's brief a repo map may take. */
const BRIEF_MAP_TOKENS = 400;

/**
 * The first directory a goal names that exists in the project, relative to
 * the root: a path to a file stands for its directory. Undefined when the
 * goal names none, or only the root.
 */
function areaNamed(goal: string, root: string): string | undefined {
  for (const raw of goal.match(/[A-Za-z0-9_.@/-]+/g) ?? []) {
    const token = raw.replace(/:\d+(?:-\d+)?$/, "").replace(/[.:,;]+$/, "").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!token.includes("/") || token.startsWith("/") || token.split("/").includes("..")) continue;
    const absolute = join(root, token);
    if (relative(root, absolute).startsWith("..") || !existsSync(absolute)) continue;
    const dir = statSync(absolute).isDirectory() ? token : dirname(token);
    if (dir && dir !== ".") return dir;
  }
  return undefined;
}

export function codeExtension(options: CodeExtensionOptions = {}): LetherExtension & BriefContribution {
  const unhook = new WeakMap<Session, () => void>();
  const sources = new WeakMap<Session, SymbolSource>();
  return {
    name: "code",
    async setup(session) {
      const service = codeService(session, { ...(options.semantic ? { semantic: options.semantic } : {}) });
      // The card is part of the stable system prompt, so it is read once here, before any thread is built.
      if (options.card !== false) await service.projectCard().catch(() => undefined);
      if (options.warm !== false) void service.index.warm();
      if (options.impact !== false) unhook.set(session, registerImpactHooks(session, service));
      // Breadcrumbs for read and grep: the index knows which symbol holds a range.
      const source: SymbolSource = {
        enclosing: (path, line, endLine) => (isIndexable(path) ? service.enclosingSymbol(path, line, endLine) : Promise.resolve(undefined)),
      };
      session.symbols = source;
      sources.set(session, source);
    },
    tools: (session, thread) => [codeTool(session, thread, codeService(session))],
    // A child starts knowing nothing; a map of the area its goal names saves it the first round of searching.
    async brief(session, _parent, _child, request) {
      const dir = areaNamed(request.goal, session.workbench.root);
      if (dir === undefined) return undefined;
      const map = await codeService(session).map(dir, { budgetTokens: BRIEF_MAP_TOKENS, budgetMs: 1500 }).catch(() => undefined);
      return map?.shown ? map.text : undefined;
    },
    async instructions(session) {
      if (options.card === false) return GUIDANCE;
      const card = await codeService(session).projectCard().catch(() => undefined);
      return card ? `${renderProjectCard(card, { checks: session.profile })}\n${GUIDANCE}` : GUIDANCE;
    },
    async dispose(session) {
      unhook.get(session)?.();
      unhook.delete(session);
      if (session.symbols === sources.get(session)) session.symbols = undefined;
      sources.delete(session);
      await existingCodeService(session)?.dispose();
      releaseCodeService(session);
      if (options.semantic && options.disposeSemantic !== false) await options.semantic.dispose();
    },
  };
}
