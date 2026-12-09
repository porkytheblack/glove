import { codeToHtml } from "shiki";
import { CodeTabsFrame } from "./code-tabs-frame";
import { CopyButton } from "./copy-button";

interface CodeBlockProps {
  code: string;
  filename?: string;
  language?: string;
}

export interface CodeTab extends CodeBlockProps {
  /** The tab's label when it should differ from the filename ("pnpm", "Server"). */
  label?: string;
}

const SHELLS = new Set(["bash", "sh", "shell", "zsh", "console"]);

async function highlight(code: string, language: string): Promise<string> {
  return codeToHtml(code, {
    lang: language,
    // Both palettes ship as CSS variables (--shiki-dark / --shiki-light);
    // globals.css picks one from <html data-theme>.
    themes: { dark: "vitesse-dark", light: "vitesse-light" },
    defaultColor: false,
  });
}

/** A file for a named file, a prompt for a shell. */
export function CodeIcon({ language }: { language: string }) {
  return (
    <svg className="code-block-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      {SHELLS.has(language) ? (
        <path d="M3 4.5l3.5 3.5L3 11.5M8.5 11.5H13" />
      ) : (
        <path d="M9 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6.5L9 2.5zM9 2.5v4h4" />
      )}
    </svg>
  );
}

/**
 * One snippet. The bar above the code names it (the file, or the language
 * when there is no file) and holds the copy button, and stays in view while a
 * long snippet scrolls past.
 */
export async function CodeBlock({ code, filename, language = "typescript" }: CodeBlockProps) {
  const source = code.trim();
  const html = await highlight(source, language);

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-block-title">
          <CodeIcon language={language} />
          <span>{filename ?? language}</span>
        </span>
        <span className="code-block-tools">
          {filename && <span className="code-block-lang">{language}</span>}
          <CopyButton text={source} describe={`Copy ${filename ?? "code"}`} />
        </span>
      </div>
      <div className="code-block-content" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

/**
 * Snippets that belong together (the files of one example, the same install
 * for each package manager) in one block, a tab each. The copy button copies
 * the tab that is showing.
 */
export async function CodeTabs({ tabs }: { tabs: CodeTab[] }) {
  const rendered = await Promise.all(
    tabs.map(async (tab) => {
      const language = tab.language ?? "typescript";
      const source = tab.code.trim();
      return {
        label: tab.label ?? tab.filename ?? language,
        filename: tab.filename,
        language,
        source,
        html: await highlight(source, language),
        shell: SHELLS.has(language),
      };
    }),
  );
  return <CodeTabsFrame tabs={rendered} />;
}
