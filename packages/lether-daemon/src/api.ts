/**
 * The request bodies the API accepts. Every body is parsed with these before
 * anything reads it; unknown fields are refused so a typo is an error, not a
 * silently ignored option.
 */
import { z } from "zod";

const label = z.string().min(1).max(200).regex(/^[\x21-\x7e]+$/, "printable ASCII without spaces");

export const createSessionBody = z.object({
  root: z.string().min(1).max(4096),
  model: z.string().min(1).max(200).optional(),
  mode: z.enum(["plan", "default", "accept-edits", "auto"]).optional(),
  trust: z.enum(["stored", "trusted", "untrusted"]).optional(),
  resume: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
  label: label.optional(),
  /** The most model calls one turn may make. */
  maxTurns: z.number().int().min(1).max(1000).optional(),
}).strict();

export const promptBody = z.object({
  prompt: z.string().min(1).max(200_000),
  /** Wait behind a running turn instead of answering 409. */
  queue: z.boolean().optional(),
  /** Hold the response until the turn ends and answer with its outcome. */
  wait: z.boolean().optional(),
}).strict();

export const respondBody = z.union([
  z.object({ decision: z.enum(["allow", "allow-always", "deny"]), note: z.string().max(500).optional() }).strict(),
  z.object({ answer: z.string().max(4000).optional() }).strict(),
]);

/** Withdraw one open request without answering it: the model is told it was cancelled, not refused by a person. */
export const cancelBody = z.object({ reason: z.string().max(500).optional() }).strict();

export const emptyBody = z.object({}).strict();

export type CreateSessionBody = z.infer<typeof createSessionBody>;
export type PromptBody = z.infer<typeof promptBody>;
export type RespondBody = z.infer<typeof respondBody>;
export type CancelBody = z.infer<typeof cancelBody>;
