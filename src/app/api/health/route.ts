import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { withRequestLogging } from "@/lib/server-logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export const GET = withRequestLogging("/api/health", () => {
  try {
    const row = getDb()
      .prepare(
        `SELECT finished_at
           FROM collector_runs
          WHERE status = 'success'
            AND dry_run = 0
            AND finished_at IS NOT NULL
          ORDER BY finished_at DESC
          LIMIT 1`,
      )
      .get() as { finished_at: string } | undefined;

    const finishedAt = row ? Date.parse(row.finished_at) : Number.NaN;
    const lastCollectorSuccessAgeMinutes = Number.isFinite(finishedAt)
      ? Math.max(0, Math.floor((Date.now() - finishedAt) / 60_000))
      : null;

    return NextResponse.json(
      { ok: true, db: "ok", lastCollectorSuccessAgeMinutes },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { ok: false, db: "error", lastCollectorSuccessAgeMinutes: null },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
});
