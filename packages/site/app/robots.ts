import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/llms";

export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    // /og-card is the page the social cards are photographed from, not a page to read.
    rules: [{ userAgent: "*", allow: "/", disallow: "/og-card" }],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
