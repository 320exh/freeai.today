import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JsonLd } from "@/components/JsonLd";
import { absoluteSiteUrl } from "@/lib/site-url";
import { buildBreadcrumbList, buildWebsiteStructuredData, serializeJsonLd } from "@/lib/structured-data";
import { buildDetailSocialMetadata } from "@/lib/social";

describe("social metadata and structured data", () => {
  it("builds Open Graph and Twitter card metadata with an absolute canonical URL", () => {
    const metadata = buildDetailSocialMetadata({
      title: "Free access to Example Model",
      description: "Best-route freshness: Seed / Demo.",
      path: "/models/example-model",
    });

    expect(metadata.openGraph).toEqual({
      title: "Free access to Example Model",
      description: "Best-route freshness: Seed / Demo.",
      type: "website",
      url: absoluteSiteUrl("/models/example-model"),
    });
    expect(metadata.twitter).toMatchObject({
      card: "summary_large_image",
      title: "Free access to Example Model",
      description: "Best-route freshness: Seed / Demo.",
    });
  });

  it("builds valid Website and ordered BreadcrumbList JSON-LD structures", () => {
    expect(buildWebsiteStructuredData({
      name: "FreeAI.today",
      description: "Free AI access details.",
      url: "https://freeai.today",
    })).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "FreeAI.today",
      description: "Free AI access details.",
      url: "https://freeai.today/",
    });

    expect(buildBreadcrumbList([
      { name: "Home", path: "/" },
      { name: "Models", path: "/models" },
      { name: "Example Model", path: "/models/example-model" },
    ])).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: absoluteSiteUrl("/") },
        { "@type": "ListItem", position: 2, name: "Models", item: absoluteSiteUrl("/models") },
        { "@type": "ListItem", position: 3, name: "Example Model", item: absoluteSiteUrl("/models/example-model") },
      ],
    });
  });

  it("escapes script-breaking characters while preserving parseable JSON-LD", () => {
    const data = { "@type": "Thing", name: "</script><script>alert(1)</script>&" };
    const serialized = serializeJsonLd(data);
    const markup = renderToStaticMarkup(createElement(JsonLd, { data }));

    expect(serialized).not.toContain("</script>");
    expect(JSON.parse(serialized)).toEqual(data);
    expect(markup).toContain('type="application/ld+json"');
    expect(markup).not.toContain("</script><script>");
  });
});
