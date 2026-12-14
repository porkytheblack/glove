/**
 * Colours, switched off as a whole when NO_COLOR is set (https://no-color.org).
 * Every state is also told by a word or a mark, so nothing depends on colour.
 */
import { createContext, useContext } from "react";

export interface Theme {
  color: boolean;
}

export const ThemeContext = createContext<Theme>({ color: true });

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** NO_COLOR counts when it is present and not empty. */
export function colorFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  return !(env.NO_COLOR !== undefined && env.NO_COLOR !== "");
}

const PALETTE = {
  user: "cyan",
  ok: "green",
  failed: "red",
  denied: "yellow",
  pending: "blue",
  warn: "yellow",
  error: "red",
  accent: "magenta",
  muted: "gray",
} as const;

export type Tone = keyof typeof PALETTE;

/** The colour for a tone, or undefined without colour. */
export function paint(theme: Theme, tone: Tone): string | undefined {
  return theme.color ? PALETTE[tone] : undefined;
}
