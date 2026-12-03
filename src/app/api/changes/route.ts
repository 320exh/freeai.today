import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { withPublicApiCache } from "@/lib/public-api-cache";
import { getChangePage } from "@/lib/queries";
import { getCategorizedChanges, CHANGE_CATEGORY_META } from "@/lib/intelligence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withRequestLogging("/api/changes", (req: Request) => {
  try {
    const url = new URL(req.url);
    const rawLimit = Number(url.searchParams.get("limit"));
    const limit = rawLimit && Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500)
      : 50;
    const rawOffset = Number(url.searchParams.get("offset"));
    const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;
    const category = url.searchParams.get("category")?.trim() || null;
    const provider = url.searchParams.get("provider")?.trim() || null;
    const model = url.searchParams.get("model")?.trim() || null;

    const page = getChangePage({ category, provider, model }, { limit, offset });
    const categorized = getCategorizedChanges(page.changes);

    return withPublicApiCache(req, NextResponse.json({
      count: categorized.length,
      limit,
      offset,
      total: page.total,
      filters: { category, provider, model },
      categories: Object.keys(CHANGE_CATEGORY_META),
      categoryCounts: page.categoryCounts,
      changes: categorized.map((c) => ({
        id: c.id,
        category: c.category,
        entityId: c.entityId,
        entityName: c.entityName,
        fieldChanged: c.fieldChanged,
        oldValue: c.oldValue,
        newValue: c.newValue,
        detectedAt: c.detectedAt,
        verifiedAt: c.verifiedAt,
        notes: c.notes,
        sourceUrl: c.sourceUrl,
        scope: c.scope,
        providerId: c.providerId,
        modelId: c.modelId,
      })),
    }));
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to load changes");
  }
});
