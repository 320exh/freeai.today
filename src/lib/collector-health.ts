import { getDb } from "./db";
import { getCollectionAge, getLatestCollectorSuccesses } from "./collector-freshness";
import { REGISTERED_COLLECTORS, type RegisteredCollectorId } from "./collectors/registry";

export const CONSECUTIVE_FAILURE_LIMIT = 3;

export interface CollectorHealthStatus {
  id: RegisteredCollectorId;
  name: string;
  state: "healthy" | "stale" | "failing";
  healthy: boolean;
  lastSuccessAgeMinutes: number | null;
  lastSuccessAgeLabel: string;
  consecutiveFailures: number;
}

interface RunStatusRow {
  status: string;
}

export function getCollectorHealthStatuses(now = Date.now()): CollectorHealthStatus[] {
  const db = getDb();
  const lastSuccessByCollector = new Map(
    getLatestCollectorSuccesses().map(({ collectorId, finishedAt }) => [collectorId, finishedAt]),
  );
  const recentRunsStatement = db.prepare(
    `SELECT status
       FROM collector_runs
      WHERE collector = ?
        AND dry_run = 0
      ORDER BY started_at DESC
      LIMIT ?`,
  );

  return REGISTERED_COLLECTORS.map(({ id, name }) => {
    const lastSuccess = lastSuccessByCollector.get(id);
    const recentRuns: RunStatusRow[] = recentRunsStatement.all(id, CONSECUTIVE_FAILURE_LIMIT).map((row) => ({
      status: typeof row.status === "string" ? row.status : "",
    }));
    let consecutiveFailures = 0;
    for (const run of recentRuns) {
      if (run.status !== "failed") break;
      consecutiveFailures++;
    }

    const age = lastSuccess
      ? getCollectionAge(lastSuccess, now)
      : { label: "never", isStale: true };
    const parsedSuccessAt = lastSuccess ? Date.parse(lastSuccess) : Number.NaN;
    const lastSuccessAgeMinutes = Number.isFinite(parsedSuccessAt)
      ? Math.max(0, Math.floor((now - parsedSuccessAt) / 60_000))
      : null;
    const failureStreak = recentRuns.length >= CONSECUTIVE_FAILURE_LIMIT &&
      consecutiveFailures === CONSECUTIVE_FAILURE_LIMIT;
    const stale = age.isStale || !lastSuccess;
    const state = failureStreak ? "failing" : stale ? "stale" : "healthy";

    return {
      id,
      name,
      state,
      healthy: state === "healthy",
      lastSuccessAgeMinutes,
      lastSuccessAgeLabel: age.label,
      consecutiveFailures,
    };
  });
}

export function collectorHealthExitCode(statuses: readonly CollectorHealthStatus[]): 0 | 1 {
  return statuses.every((status) => status.healthy) ? 0 : 1;
}

export function formatCollectorHealthStatus(status: CollectorHealthStatus): string {
  const label = status.state === "healthy" ? "OK" : status.state.toUpperCase();
  const failureNote = status.consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT
    ? `; last ${CONSECUTIVE_FAILURE_LIMIT} non-dry runs failed`
    : "";
  return `[${label}] ${status.name}: last successful run ${status.lastSuccessAgeLabel}${failureNote}`;
}
