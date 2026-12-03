import { absoluteSiteUrl } from "@/lib/site-url";

export interface BreadcrumbData {
  name: string;
  path: string;
}

export function buildWebsiteStructuredData({
  name,
  description,
  url,
}: {
  name: string;
  description: string;
  url: string;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    description,
    url: new URL(url).toString(),
  };
}

export function buildBreadcrumbList(items: BreadcrumbData[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map(({ name, path }, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: absoluteSiteUrl(path),
    })),
  };
}

export function serializeJsonLd(data: unknown): string {
  const escaped: Record<string, string> = {
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029",
  };

  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (character) => escaped[character]);
}
