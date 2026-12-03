import { apiErrorResponse } from "@/lib/api-error";
import { filterChangesForFeed, renderAtomChangeFeed } from "@/lib/change-feed";
import { getCategorizedChanges } from "@/lib/intelligence";
import { getChanges } from "@/lib/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readFilter(params: URLSearchParams, shortName: string, longName?: string): string | null {
  const value = params.get(shortName) ?? (longName ? params.get(longName) : null);
  return value?.trim() || null;
}

export function GET(request: Request): Response {
  try {
    const url = new URL(request.url);
    const filters = {
      category: readFilter(url.searchParams, "cat", "category"),
      provider: readFilter(url.searchParams, "prov", "provider"),
      model: readFilter(url.searchParams, "model"),
    };
    const changes = filterChangesForFeed(
      getCategorizedChanges(getChanges(200)),
      filters,
    );
    const siteUrl = process.env.SITE_URL ?? "https://freeai.today";
    const body = renderAtomChangeFeed(changes, siteUrl);

    return new Response(body, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "application/atom+xml; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return apiErrorResponse(request, error, "Failed to load change feed");
  }
}
