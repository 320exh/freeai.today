import { getDb } from "./db";
import { getCollectionAge, getLatestCollectorFreshness } from "./collector-freshness";
import { REGISTERED_COLLECTORS, type RegisteredCollectorId } from "./collectors/registry";

export const CONSECUTIVE_FAILURE_LIMIT = 3;

export interface CollectorHealthStatus {
  id: RegisteredCollectorId;
  name: string;
  state: "healthy" | "stale" | "failing";
  healthy: boolean;
  lastRefreshAgeMinutes: number | null;
  lastRefreshAgeLabel: string;
  consecutiveFailures: number;
  latestRunStatus: string | null;
  refreshComplete: boolean;
  refreshedClaimCount: number | null;
  requiredClaimCount: number | null;
}

interface RunStatusRow {
  status: string;
}

export function getCollectorHealthStatuses(now = Date.now()): CollectorHealthStatus[] {
  const db = getDb();
  const refreshByCollector = new Map(
    getLatestCollectorFreshness().map((refresh) => [refresh.collectorId, refresh]),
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
    const refresh = refreshByCollector.get(id);
    const recentRuns: RunStatusRow[] = recentRunsStatement.all(id, CONSECUTIVE_FAILURE_LIMIT).map((row) => ({
      status: typeof row.status === "string" ? row.status : "",
    }));
    let consecutiveFailures = 0;
    for (const run of recentRuns) {
      if (run.status !== "failed") break;
      consecutiveFailures++;
    }

    const age = refresh
      ? getCollectionAge(refresh.finishedAt, now)
      : { label: "never", isStale: true };
    const parsedRefreshAt = refresh ? Date.parse(refresh.finishedAt) : Number.NaN;
    const lastRefreshAgeMinutes = Number.isFinite(parsedRefreshAt)
      ? Math.max(0, Math.floor((now - parsedRefreshAt) / 60_000))
      : null;
    const failureStreak = recentRuns.length >= CONSECUTIVE_FAILURE_LIMIT &&
      consecutiveFailures === CONSECUTIVE_FAILURE_LIMIT;
    const stale = age.isStale || !refresh || (id === "google" && !refresh.refreshComplete);
    const state = failureStreak ? "failing" : stale ? "stale" : "healthy";

    return {
      id,
      name,
      state,
      healthy: state === "healthy",
      lastRefreshAgeMinutes,
      lastRefreshAgeLabel: age.label,
      consecutiveFailures,
      latestRunStatus: refresh?.latestRunStatus ?? null,
      refreshComplete: refresh?.refreshComplete ?? false,
      refreshedClaimCount: refresh?.refreshedClaimCount ?? null,
      requiredClaimCount: refresh?.requiredClaimCount ?? null,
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
  if (status.id === "google") {
    const coverage = status.requiredClaimCount === null
      ? "no required claim coverage recorded"
      : `${status.refreshedClaimCount ?? 0}/${status.requiredClaimCount} required claims refreshed`;
    const outcome = status.refreshComplete
      ? "complete evidence refresh"
      : status.latestRunStatus
        ? `${status.latestRunStatus} evidence refresh incomplete`
        : "no evidence refresh recorded";
    return `[${label}] ${status.name}: ${outcome} ${status.lastRefreshAgeLabel} (${coverage})${failureNote}`;
  }
  return `[${label}] ${status.name}: last successful run ${status.lastRefreshAgeLabel}${failureNote}`;
}
