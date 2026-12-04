import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { getVerificationQueue, detectDataQualityIssues, type QueueSeverity } from "@/lib/queries";
import { verifyBasicAuth, unauthorizedResponse } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withRequestLogging("/api/verification-queue", async (req: Request) => {
  const username = await verifyBasicAuth(req.headers.get("authorization"));
  if (!username) {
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
    });
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to load verification queue");
  }
});
