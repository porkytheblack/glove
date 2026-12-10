/**
 * Reading and writing the small JSON files configuration lives in.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, basename, join } from "node:path";

export type JsonRead =
  | { status: "missing" }
  | { status: "loaded"; value: Record<string, unknown>; text: string }
  | { status: "error"; error: string };

/** A JSON object from disk. A file that does not parse is an error to report, never a crash. */
export function readJsonObject(path: string): JsonRead {
  let text: string;
  try {
    if (!existsSync(path)) return { status: "missing" };
    text = readFileSync(path, "utf8");
  } catch (cause) {
    return { status: "error", error: `${path}: cannot be read (${cause instanceof Error ? cause.message : String(cause)})` };
  }
  if (!text.trim()) return { status: "loaded", value: {}, text };
  try {
    const value = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    if (!isObject(value)) return { status: "error", error: `${path}: the top level must be a JSON object` };
    return { status: "loaded", value, text };
  } catch (cause) {
    return { status: "error", error: `${path}: malformed JSON (${cause instanceof Error ? cause.message : String(cause)})` };
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Replace a file in one step: a reader sees the old content or the new,
 * never half of one. The temporary file sits in the same directory so the
 * rename does not cross file systems.
 */
export function writeFileAtomic(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const existingMode = mode ?? (existsSync(path) ? statSync(path).mode & 0o777 : undefined);
  try {
    writeFileSync(temp, content, existingMode !== undefined ? { mode: existingMode } : {});
    renameSync(temp, path);
  } catch (cause) {
    try { unlinkSync(temp); } catch { /* already gone */ }
    throw cause;
  }
}

/** The indentation a JSON file already uses, so a rewrite keeps its look. */
export function detectIndent(text: string): string | number {
  const line = /^([ \t]+)\S/m.exec(text);
  return line ? line[1]! : 2;
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** JSON with sorted keys, so equal values hash equally. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
