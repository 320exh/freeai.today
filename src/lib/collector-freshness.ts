import { getDb } from "./db";
import { GEMINI_EVIDENCE_MODEL_IDS } from "./collectors/gemini-evidence";
import {
  summarizeCollectorEvidence,
  type CollectorEvidenceCoverage,
  type CollectorEvidenceExpectation,
  type StoredClaimEvidence,
} from "./collector-evidence-health";

export const COLLECTOR_STALE_AFTER_MS = 6 * 60 * 60 * 1000;
export const GEMINI_CLAIM_KEYS = ["catalog_listing", "pricing", "lifecycle"] as const;

/** One of each required claim key for every exact model ID in the Gemini set. */
const GEMINI_REQUIRED_CLAIM_COUNT = GEMINI_EVIDENCE_MODEL_IDS.length * GEMINI_CLAIM_KEYS.length;

export interface LatestCollectorFreshness {
  collectorId: string;
  providerName: string;
  finishedAt: string;
  latestRunStatus: string;
  /** Gemini is complete only when every required claim was evaluated in this run. */
  refreshComplete: boolean;
  refreshedClaimCount: number | null;
  requiredClaimCount: number | null;
  evidenceCoverage: CollectorEvidenceCoverage | null;
}

interface CollectorRunRow {
  id: string;
  collector_id: string;
  provider_name: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  error_count: number | null;
  summary: string | null;
}

interface ClaimEvidenceRow {
  availability_id: string;
  claim_key: string;
  value_json: string;
  source_id: string | null;
  source_url: string;
  observed_at: string;
  freshness_ttl_ms: number;
}

interface CollectorRunSummary {
  evidenceExpectations?: CollectorEvidenceExpectation;
}

function parseEvidenceExpectations(summary: string | null): CollectorEvidenceExpectation | null {
  if (!summary) return null;
  try {
    const parsed = JSON.parse(summary) as CollectorRunSummary;
    const expectations = parsed.evidenceExpectations;
    if (
      !expectations ||
      !Array.isArray(expectations.exactModelIds) ||
      !expectations.exactModelIds.every((id) => typeof id === "string") ||
      !Array.isArray(expectations.claimKeys) ||
      !expectations.claimKeys.every((claimKey) => typeof claimKey === "string")
    ) {
      return null;
    }
    return {
      exactModelIds: expectations.exactModelIds,
      claimKeys: expectations.claimKeys,
    };
  } catch {
    return null;
  }
}

function availabilityIdFor(collectorId: string, exactModelId: string): string {
  return collectorId === "openrouter"
    ? `openrouter__${exactModelId}__openrouter`
    : `${exactModelId}__${collectorId}`;
}

function getEvidenceCoverage(
  db: ReturnType<typeof getDb>,
  collectorId: string,
  run: Pick<CollectorRunRow, "started_at" | "finished_at">,
  expectations: CollectorEvidenceExpectation,
  now: number,
): CollectorEvidenceCoverage {
  const exactClaims = expectations.exactModelIds.flatMap((exactModelId) =>
    expectations.claimKeys.map((claimKey) => ({
      availabilityId: availabilityIdFor(collectorId, exactModelId),
      exactModelId,
      claimKey,
    })),
  );
  const claimKeys = [...new Set(expectations.claimKeys)];
  if (claimKeys.length === 0 || exactClaims.length === 0) {
    return summarizeCollectorEvidence(
      collectorId,
      exactClaims,
      new Map(),
      { startedAt: run.started_at, finishedAt: run.finished_at ?? run.started_at },
      now,
    );
  }
  const rows = db.prepare(
    `SELECT availability_id, claim_key, value_json, source_id, source_url, observed_at, freshness_ttl_ms
       FROM availability_claim_evidence
      WHERE claim_key IN (${claimKeys.map(() => "?").join(",")})`,
  ).all(...claimKeys) as unknown as ClaimEvidenceRow[];
  const expectedAvailabilityIds = new Set(exactClaims.map((claim) => claim.availabilityId));
  const evidenceByKey = new Map<string, StoredClaimEvidence>();
  for (const row of rows) {
    if (!expectedAvailabilityIds.has(row.availability_id)) continue;
    evidenceByKey.set(`${row.availability_id}\u0000${row.claim_key}`, {
      valueJson: row.value_json,
      sourceId: row.source_id,
      sourceUrl: row.source_url,
      observedAt: row.observed_at,
      freshnessTtlMs: Number(row.freshness_ttl_ms),
    });
  }
  return summarizeCollectorEvidence(
    collectorId,
    exactClaims,
    evidenceByKey,
    { startedAt: run.started_at, finishedAt: run.finished_at ?? run.started_at },
    now,
  );
}

/**
 * Returns the most recent freshness checkpoint per collector. For Gemini, the
 * latest run is current only when all 24 exact-ID claims were written with
 * evaluated payloads inside that run's timestamps. An explicitly evaluated
 * `unknown` value counts as a claim; a retained older row does not.
 */
export function getLatestCollectorFreshness(
  now = Date.now(),
  db: ReturnType<typeof getDb> = getDb(),
): LatestCollectorFreshness[] {
  const rows = db.prepare(
    `SELECT cr.collector AS collector_id,
            COALESCE(p.name, cr.collector) AS provider_name,
            cr.started_at,
            cr.finished_at,
            cr.summary
       FROM collector_runs cr
       LEFT JOIN providers p ON p.id = cr.collector
      WHERE cr.status = 'success'
        AND cr.dry_run = 0
        AND cr.finished_at IS NOT NULL
        AND cr.collector <> 'google'
        AND cr.id = (
          SELECT latest.id
            FROM collector_runs latest
           WHERE latest.collector = cr.collector
             AND latest.status = 'success'
             AND latest.dry_run = 0
             AND latest.finished_at IS NOT NULL
           ORDER BY latest.finished_at DESC, latest.started_at DESC
           LIMIT 1
        )`,
  ).all() as Omit<CollectorRunRow, "id" | "status" | "error_count">[];

  const freshness: LatestCollectorFreshness[] = rows.map((row) => {
    const expectations = parseEvidenceExpectations(row.summary);
    const evidenceCoverage = expectations
      ? getEvidenceCoverage(db, row.collector_id, row, expectations, now)
      : null;
    return {
      collectorId: row.collector_id,
      providerName: row.provider_name,
      finishedAt: row.finished_at!,
      latestRunStatus: "success",
      // A successful run from before exact-ID expectations were recorded is
      // not sufficient evidence for current route claims.
      refreshComplete: evidenceCoverage?.complete ?? false,
      refreshedClaimCount: evidenceCoverage?.refreshedClaimCount ?? null,
      requiredClaimCount: evidenceCoverage?.requiredClaimCount ?? null,
      evidenceCoverage,
    };
  });

  const latestGeminiRun = db.prepare(
    `SELECT cr.id,
            cr.collector AS collector_id,
            COALESCE(p.name, cr.collector) AS provider_name,
            cr.started_at,
            cr.finished_at,
            cr.status,
            cr.error_count,
            cr.summary
       FROM collector_runs cr
       LEFT JOIN providers p ON p.id = cr.collector
      WHERE cr.collector = 'google'
        AND cr.dry_run = 0
      ORDER BY cr.started_at DESC, cr.finished_at DESC
      LIMIT 1`,
  ).get() as CollectorRunRow | undefined;

  if (latestGeminiRun) {
    const coverage = getEvidenceCoverage(
      db,
      latestGeminiRun.collector_id,
      latestGeminiRun,
      {
        exactModelIds: [...GEMINI_EVIDENCE_MODEL_IDS],
        claimKeys: [...GEMINI_CLAIM_KEYS],
      },
      now,
    );
    const canComplete =
      (latestGeminiRun.status === "success" || latestGeminiRun.status === "partial") &&
      (latestGeminiRun.error_count ?? 0) === 0;
    freshness.push({
      collectorId: latestGeminiRun.collector_id,
      providerName: latestGeminiRun.provider_name,
      finishedAt: latestGeminiRun.finished_at ?? latestGeminiRun.started_at,
      latestRunStatus: latestGeminiRun.status,
      refreshComplete: canComplete && coverage.complete,
      refreshedClaimCount: coverage.refreshedClaimCount,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
      evidenceCoverage: coverage,
    });
  }

  return freshness.sort((a, b) => a.providerName.localeCompare(b.providerName));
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
