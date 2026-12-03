import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { withPublicApiCache } from "@/lib/public-api-cache";
import { getAllProviders } from "@/lib/queries";
import { serializeProvider } from "@/lib/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withRequestLogging("/api/providers", (req: Request) => {
  try {
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
    const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
    const all = getAllProviders();
    return withPublicApiCache(req, NextResponse.json({
      count: all.length,
      limit,
      offset,
      providers: all.slice(offset, offset + limit).map(serializeProvider),
    }));
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to load providers");
  }
});
