// What the parent tells the child when it starts, as the first message. It
// comes over the channel and not on the command line, where other programs
// could read it.

import type { Marks } from "../marks.js";
import type { TrustedKeys } from "../trust.js";
import type { ChannelEvent, ChannelRequest } from "../messages.js";
import type { HttpLimits } from "./http.js";

export interface ChildConfig {
  readonly role: "executor" | "key-service";
  /** The process's own folder, by its real path. */
  readonly folder: string;
  /** Whether an executor holds the owners' keys as well. */
  readonly keyService: boolean;
  /** For a key service: the executors whose releases it answers. */
  readonly executors: ReadonlyArray<string>;
  /** Keyholders to believe from the start, by owner. */
  readonly keyholders: Readonly<Record<string, TrustedKeys>>;
  readonly tools: ReadonlyArray<{ readonly name: string; readonly marks: Marks; readonly module: string; readonly server?: string }>;
  readonly http: HttpLimits & { readonly privateOrigins: ReadonlyArray<string>; readonly ca?: string };
  readonly toolTimeoutMs: number;
  readonly windowMs: number;
  readonly testing: boolean;
}

export type ToChild = { readonly start: ChildConfig } | { readonly id: number; readonly message: ChannelRequest };

export type FromChild =
  | { readonly ready: true }
  | { readonly refused: string }
  | { readonly id: number; readonly reply: unknown }
  | { readonly id: number; readonly error: { readonly code: string; readonly message: string } }
  | { readonly event: ChannelEvent };
