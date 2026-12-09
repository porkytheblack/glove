"use client";

import { useCallback, useId, useRef, useState } from "react";
import { CopyButton } from "./copy-button";

export interface RenderedCodeTab {
  label: string;
  filename?: string;
  language: string;
  source: string;
  html: string;
  shell: boolean;
}

/** The interactive half of CodeTabs: highlighting is done on the server. */
export function CodeTabsFrame({ tabs }: { tabs: RenderedCodeTab[] }) {
  const [active, setActive] = useState(0);
  const id = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const current = tabs[active] ?? tabs[0];

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      const next =
        event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : step ? (active + step + tabs.length) % tabs.length : -1;
      if (next < 0) return;
      event.preventDefault();
      setActive(next);
      buttons.current[next]?.focus();
    },
    [active, tabs.length],
  );

  if (!current) return null;

  return (
    <div className="code-block code-tabs">
      <div className="code-block-header">
        <div className="code-tabs-list" role="tablist" aria-label="Files in this example" onKeyDown={onKeyDown}>
          {tabs.map((tab, index) => (
            <button
              key={tab.label}
              ref={(element) => { buttons.current[index] = element; }}
              type="button"
              role="tab"
              id={`${id}-tab-${index}`}
              aria-selected={index === active}
              aria-controls={`${id}-panel-${index}`}
              tabIndex={index === active ? 0 : -1}
              className="code-tab"
              onClick={() => setActive(index)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="code-block-tools">
          <span className="code-block-lang">{current.language}</span>
          <CopyButton text={() => current.source} describe={`Copy ${current.filename ?? current.label}`} />
        </span>
      </div>
      {tabs.map((tab, index) => (
        <div
          key={tab.label}
          role="tabpanel"
          id={`${id}-panel-${index}`}
          aria-labelledby={`${id}-tab-${index}`}
          hidden={index !== active}
          className="code-block-content"
          dangerouslySetInnerHTML={{ __html: tab.html }}
        />
      ))}
    </div>
  );
}
