import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { getModelView, scoreModel } from "@/lib/queries";
import { serializeModelView } from "@/lib/api";
import { withPublicApiCache } from "@/lib/public-api-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withRequestLogging(
  "/api/models/[id]",
  async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await params;
    const m = getModelView(id);
    if (!m) return NextResponse.json({ error: "Model not found" }, { status: 404 });
    const { harnessCompat, sources, changes, ...view } = m;
    return withPublicApiCache(req, NextResponse.json({
      ...serializeModelView(view),
      score: scoreModel(view),
      harnessCompat,
      sources,
      changes,
    }));
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to load model");
  }
  },
);
