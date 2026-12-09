import type { Metadata } from "next";
import localFont from "next/font/local";
import { SiteNav } from "@/components/site-nav";
import { SiteFooter } from "@/components/site-footer";
import { themeBootScript } from "@/components/theme-toggle";
import "./globals.css";

// Self-hosted (the latin subsets, OFL; see fonts/README.md). next/font/google
// downloads from Google Fonts at build time, and Google sometimes answers with
// font addresses that have no file extension, which crashes Next 15's loader
// (vercel/next.js#99114) and failed production builds.
const dmSans = localFont({
  src: [
    { path: "./fonts/dm-sans-latin.woff2", weight: "300 600", style: "normal" },
    { path: "./fonts/dm-sans-latin-italic.woff2", weight: "300 600", style: "italic" },
  ],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "./fonts/jetbrains-mono-latin.woff2",
  weight: "400 500",
  variable: "--font-mono",
  display: "swap",
});

const siteUrl = "https://glove.dterminal.net";
const description =
  "The open-source TypeScript stack for agent systems — Glove capabilities plus Foundry's file-routed runtime, dynamic instances, and inspection workbench.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Glove",
    template: "%s | Glove",
  },
  description,
  openGraph: {
    type: "website",
    siteName: "Glove",
    title: "Glove",
    description,
    url: siteUrl,
    images: [
      {
        url: "/og.jpg",
        width: 1200,
        height: 630,
        alt: "Glove: agents that do cool things. A framework with primitives for all your agent\u2019s needs.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Glove",
    description,
    images: ["/og.jpg"],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // data-theme is set by the boot script before React hydrates, so the
    // server-rendered <html> legitimately differs from the client's.
    // The font variables sit on <html> so :root's --sans and --mono can use them.
    <html lang="en" className={`${dmSans.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <SiteNav />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
