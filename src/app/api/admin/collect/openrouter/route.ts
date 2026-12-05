import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { runOpenRouterCollector } from "@/lib/collectors/run";
import { getLastCollectorRuns } from "@/lib/queries";
import {
  verifyAdminReadOnlyAuth,
  verifyBasicAuth,
  unauthorizedResponse,
} from "@/lib/auth";

function originOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function validateSameOrigin(req: NextRequest): boolean {
  const host = req.headers.get("host");

  if (!host) return false;

  const expectedOrigin = `https://${host}`;

  return (
    originOf(req.headers.get("origin")) === expectedOrigin ||
    originOf(req.headers.get("referer")) === expectedOrigin
  );
}

export const POST = withRequestLogging("/api/admin/collect/openrouter", async (req: NextRequest) => {
  const username = await verifyBasicAuth(req.headers.get("authorization"));
  if (!username) {
    return unauthorizedResponse();
  }

  if (!validateSameOrigin(req)) {
    return NextResponse.json(
      { error: "CSRF validation failed: invalid origin" },
      { status: 403 }
    );
  }

  const dryRun = req.nextUrl.searchParams.get("dryRun") === "1";
  try {
    const report = await runOpenRouterCollector({ dryRun });
    return NextResponse.json({ ok: report.status !== "failed", report });
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to run OpenRouter collector", { ok: false });
  }
});

export const GET = withRequestLogging("/api/admin/collect/openrouter", async (req: NextRequest) => {
  if (!(await verifyAdminReadOnlyAuth(req.headers.get("authorization")))) {
    return unauthorizedResponse();
  }
  return NextResponse.json({ runs: getLastCollectorRuns(20) }, {
    headers: { "Cache-Control": "no-store" },
  });
});
