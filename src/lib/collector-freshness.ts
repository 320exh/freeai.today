import { getDb } from "./db";

export const COLLECTOR_STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export interface LatestCollectorSuccess {
  collectorId: string;
  providerName: string;
  finishedAt: string;
}

export function getLatestCollectorSuccesses(): LatestCollectorSuccess[] {
  const rows = getDb().prepare(
    `SELECT cr.collector AS collector_id,
            COALESCE(p.name, cr.collector) AS provider_name,
            MAX(cr.finished_at) AS finished_at
       FROM collector_runs cr
       LEFT JOIN providers p ON p.id = cr.collector
      WHERE cr.status = 'success'
        AND cr.dry_run = 0
        AND cr.finished_at IS NOT NULL
      GROUP BY cr.collector
      ORDER BY provider_name COLLATE NOCASE`,
  ).all() as { collector_id: string; provider_name: string; finished_at: string }[];

  return rows.map((row) => ({
    collectorId: row.collector_id,
    providerName: row.provider_name,
    finishedAt: row.finished_at,
  }));
}

export interface CollectionAge {
  label: string;
  isStale: boolean;
}

export function getCollectionAge(finishedAt: string, now = Date.now()): CollectionAge {
  const finishedAtMs = Date.parse(finishedAt);
  if (!Number.isFinite(finishedAtMs)) {
    return { label: "unknown", isStale: true };
  }

  const ageMs = Math.max(0, now - finishedAtMs);
  let label: string;
  if (ageMs < 60_000) {
    label = "just now";
  } else if (ageMs < 60 * 60 * 1000) {
    label = `${Math.floor(ageMs / 60_000)} min ago`;
  } else {
    label = `${Math.floor(ageMs / (60 * 60 * 1000))} h ago`;
  }

  return {
    label,
    isStale: ageMs >= COLLECTOR_STALE_AFTER_MS,
  };
}
