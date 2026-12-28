import Link from "next/link";
import { GloveLogo } from "@/components/glove-logo";
import { CradleLogo } from "@/components/cradle-logo";

const columns: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  {
    title: "Learn",
    links: [
      { label: "Overview", href: "/docs" },
      { label: "First principles", href: "/docs/first-principles" },
      { label: "Primitives map", href: "/docs/primitives" },
      { label: "Build it up", href: "/docs/build/loop" },
      { label: "Harness blueprints", href: "/docs/harnesses" },
      { label: "Quickstart", href: "/docs/getting-started" },
      { label: "Showcase", href: "/docs/showcase" },
    ],
  },
  {
    title: "Foundry",
    links: [
      { label: "Overview", href: "/foundry" },
      { label: "Handbook", href: "/foundry/docs" },
      { label: "Tutorial", href: "/foundry/docs/tutorial" },
      { label: "OpenAI-compatible API", href: "/foundry/docs/openai-compatible" },
      { label: "Inspector & WebChat", href: "/foundry/docs/observability" },
      { label: "Deploy on Kuiper", href: "/foundry/docs/kuiper" },
      { label: "API reference", href: "/foundry/docs/reference" },
      { label: "FAQ", href: "/foundry/docs/faq" },
    ],
  },
  {
    title: "Capabilities",
    links: [
      { label: "Terminals", href: "/docs/terminals" },
      { label: "Caches", href: "/docs/caches" },
      { label: "Memory", href: "/docs/memory" },
      { label: "Scratchpad", href: "/docs/scratchpad" },
      { label: "Working Environment", href: "/docs/working-environment" },
      { label: "Code Execution", href: "/docs/code-execution" },
      { label: "Realtime Voice", href: "/docs/realtime-voice" },
      { label: "Realtime Agents", href: "/docs/realtime" },
      { label: "Image Workflows", href: "/docs/image" },
      { label: "Video Workflows", href: "/docs/video" },
      { label: "Browsers & Sandboxes", href: "/docs/execution" },
      { label: "MCP", href: "/docs/mcp" },
      { label: "Mesh", href: "/docs/mesh" },
    ],
  },
  {
    title: "For LLMs",
    links: [
      // Plain text routes, not pages — let the browser fetch them directly.
      { label: "llms.txt", href: "/llms.txt", external: true },
      { label: "llms-full.txt", href: "/llms-full.txt", external: true },
      { label: "Foundry llms.txt", href: "/foundry/llms.txt", external: true },
      { label: "Agent Skill", href: "/docs/agent-skill" },
    ],
  },
  {
    title: "Community",
    links: [
      { label: "GitHub", href: "https://github.com/porkytheblack/glove", external: true },
      { label: "Kuiper", href: "https://kuiper.sh", external: true },
      { label: "v4 Release Notes", href: "/docs/v4" },
      { label: "Used by Proxima", href: "https://proximadroids.com", external: true },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer>
      <div className="footer-inner">
        <div className="footer-brand">
          <div className="footer-brand-row">
            <GloveLogo className="footer-logo" />
            <span className="footer-brand-name">Glove</span>
          </div>
          <span className="footer-tagline">
            The open-source TypeScript stack for complete agent systems.
          </span>
        </div>
        <div className="footer-cols">
          {columns.map((col) => (
            <div key={col.title} className="footer-col">
              <span className="footer-col-title">{col.title}</span>
              {col.links.map((link) =>
                link.external ? (
                  <a
                    key={link.label}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {link.label}
                  </a>
                ) : (
                  <Link key={link.label} href={link.href}>
                    {link.label}
                  </Link>
                ),
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="footer-bottom">
        <span className="footer-credit">
          A product by
          <CradleLogo className="cradle-logo" />
          <span className="cradle-name">Cradle Research</span>
        </span>
        <span>MIT Licensed &middot; &copy; 2026</span>
      </div>
    </footer>
  );
}
