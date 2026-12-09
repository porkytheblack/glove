import type { Metadata } from "next";
import { DocsToc } from "@/components/docs-toc";
import { FoundryDocsSidebar } from "@/components/foundry-docs-sidebar";
import { FoundryBreadcrumb, FoundryPager } from "@/components/foundry-docs-chrome";
import { PageActions } from "@/components/page-actions";

const description = "Build, run, inspect, and deploy typed agent systems with Glove Foundry.";

export const metadata: Metadata = {
  title: { default: "Foundry docs", template: "%s | Glove Foundry" },
  description,
  // Pages under here set their own title; the card is Foundry's.
  openGraph: {
    type: "website",
    siteName: "Glove",
    title: "Glove Foundry docs",
    description,
    images: [{ url: "/og/foundry.jpg", width: 1200, height: 630, alt: "Glove Foundry: agentic systems that do cool things" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Glove Foundry docs",
    description,
    images: ["/og/foundry.jpg"],
  },
};

export default function FoundryDocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="docs-layout foundry-docs-layout">
      <FoundryDocsSidebar />
      <div className="docs-main">
        <FoundryBreadcrumb />
        {children}
        <FoundryPager />
        <PageActions />
      </div>
      <DocsToc />
    </div>
  );
}
