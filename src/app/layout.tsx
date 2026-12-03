import type { Metadata } from "next";
import { JsonLd } from "@/components/JsonLd";
import { getSiteBaseUrl } from "@/lib/site-url";
import { buildWebsiteStructuredData } from "@/lib/structured-data";
import "./globals.css";

const SITE_NAME = "FreeAI.today";
const SITE_DESCRIPTION =
  "Track which AI models are free right now: free tiers, free credits, aggregators, local models, and coding-harness compatibility. Verified sources, change history, live status.";
const SITE_URL = getSiteBaseUrl();

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "FreeAI.today — Free AI available today",
    template: "%s · FreeAI.today",
  },
  description: SITE_DESCRIPTION,
  keywords: ["free AI models", "free LLM", "free AI API", "open source models", "AI coding harness", "Claude Code", "OpenCode"],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <JsonLd data={buildWebsiteStructuredData({ name: SITE_NAME, description: SITE_DESCRIPTION, url: SITE_URL })} />
        {children}
      </body>
    </html>
  );
}
