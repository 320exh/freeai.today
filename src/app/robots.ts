import type { MetadataRoute } from "next";
import { getIndexableRoutes, getSiteBaseUrl } from "@/lib/seo";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  const base = getSiteBaseUrl();
  const routes = getIndexableRoutes();
  return {
    rules: [
      {
        userAgent: "*",
        allow: routes.map((route) => route.path),
        disallow: ["/", "/admin", "/api/", "/compare", "/models/", "/providers/", "/harnesses/"],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
