import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { getVerificationQueue, detectDataQualityIssues, type QueueSeverity } from "@/lib/queries";
import { verifyAdminReadOnlyAuth, unauthorizedResponse } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export const GET = withRequestLogging("/api/verification-queue", async (req: Request) => {
  if (!(await verifyAdminReadOnlyAuth(req.headers.get("authorization")))) {
    return unauthorizedResponse();
  }
  try {
    const url = new URL(req.url);
    const p = url.searchParams;
    const severity = (p.get("severity") as QueueSeverity) || "all";
    const provider = p.get("provider")?.trim() || undefined;
    const model = p.get("model")?.trim() || undefined;
    const queue = getVerificationQueue({ provider, model, severity });
    const dataIssues = detectDataQualityIssues();
    const issues = dataIssues.filter((issue) => issue.severity !== "info");
    return NextResponse.json({
      count: queue.length,
      needsVerification: queue.length,
      contradictionCount: issues.length,
      queue,
      contradictions: issues,
      dataIssueCount: dataIssues.length,
      dataIssues,
    }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to load verification queue");
  }
});
