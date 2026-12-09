"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface CopyButtonProps {
  /** The text to copy, or a function read at click time (for a tabbed block). */
  text: string | (() => string);
  label?: string;
  /** Said to screen readers, e.g. "Copy agent.ts". Defaults to the label. */
  describe?: string;
}

async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // No clipboard permission (an insecure origin, an embedded frame).
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  }
}

export function CopyButton({ text, label = "Copy", describe }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(reset.current), []);

  const handleCopy = useCallback(async () => {
    await writeClipboard(typeof text === "function" ? text() : text);
    setCopied(true);
    clearTimeout(reset.current);
    reset.current = setTimeout(() => setCopied(false), 2000);
  }, [text]);

  return (
    <button
      type="button"
      className="copy-btn"
      data-copied={copied ? "" : undefined}
      onClick={handleCopy}
      aria-label={copied ? "Copied" : describe ?? label}
    >
      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        {copied ? (
          <path d="M3.5 8.5l3 3 6-7" />
        ) : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M10.5 5.5v-1a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4.5v5A1.5 1.5 0 0 0 4 11h1.5" />
          </>
        )}
      </svg>
      {/* Both labels are laid out, so the button keeps its width when it flips. */}
      <span className="copy-btn-label" aria-hidden="true">
        <span>{label}</span>
        <span>Copied</span>
      </span>
    </button>
  );
}
