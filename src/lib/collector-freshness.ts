import { getDb } from "./db";
import { GEMINI_EVIDENCE_MODEL_IDS } from "./collectors/gemini-evidence";

export const COLLECTOR_STALE_AFTER_MS = 6 * 60 * 60 * 1000;

const GEMINI_CLAIM_KEYS = ["catalog_listing", "pricing", "lifecycle"] as const;
/** One of each required claim key for every exact model ID in the Gemini set. */
const GEMINI_REQUIRED_CLAIM_COUNT = GEMINI_EVIDENCE_MODEL_IDS.length * GEMINI_CLAIM_KEYS.length;
const GEMINI_LIFECYCLE_STATUSES = new Set([
  "current",
  "current_restricted",
  "scheduled_shutdown",
  "deprecated_alias",
  "shutdown",
  "unknown",
]);
const GEMINI_PRICING_CLASSIFICATIONS = new Set([
  "free_tier",
  "free_tier_via_redirect",
  "paid",
  "unknown",
]);

export interface LatestCollectorFreshness {
  collectorId: string;
  providerName: string;
  finishedAt: string;
  latestRunStatus: string;
  /** Gemini is complete only when every required claim was evaluated in this run. */
  refreshComplete: boolean;
  refreshedClaimCount: number | null;
  requiredClaimCount: number | null;
}

interface GeminiRunRow {
  collector_id: string;
  provider_name: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  error_count: number | null;
}

interface GeminiEvidenceRow {
  availability_id: string;
  claim_key: string;
  value_json: string;
  source_id: string | null;
  source_url: string;
  observed_at: string;
  freshness_ttl_ms: number;
}

function isEvaluatedGeminiClaim(row: GeminiEvidenceRow, modelId: string): boolean {
  if (
    !row.source_id ||
    !row.source_url ||
    row.freshness_ttl_ms <= 0
  ) {
    return false;
  }

  let value: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(row.value_json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    value = parsed as Record<string, unknown>;
  } catch {
    return false;
  }

  if (value.exactModelId !== modelId) return false;

  switch (row.claim_key) {
    case "catalog_listing":
      return typeof value.listed === "boolean" && typeof value.publicDocsMentioned === "boolean";
    case "pricing":
      if (
        !GEMINI_PRICING_CLASSIFICATIONS.has(String(value.classification)) ||
        typeof value.publishedFreeTier !== "boolean"
      ) {
        return false;
      }
      return value.classification === "free_tier" || value.classification === "free_tier_via_redirect"
        ? value.publishedFreeTier
        : !value.publishedFreeTier;
    case "lifecycle":
      return GEMINI_LIFECYCLE_STATUSES.has(String(value.status));
    default:
      return false;
  }
}

function getGeminiRunClaimCoverage(
  db: ReturnType<typeof getDb>,
  run: GeminiRunRow,
): { refreshedClaimCount: number; allRequiredClaimsRefreshed: boolean } {
  const startedAt = Date.parse(run.started_at);
  const finishedAt = Date.parse(run.finished_at ?? "");
  if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt) {
    return { refreshedClaimCount: 0, allRequiredClaimsRefreshed: false };
  }

  const availabilityIds = GEMINI_EVIDENCE_MODEL_IDS.map((id) => `${id}__google`);
  const rows = db.prepare(
    `SELECT availability_id, claim_key, value_json, source_id, source_url, observed_at, freshness_ttl_ms
       FROM availability_claim_evidence
      WHERE availability_id IN (${availabilityIds.map(() => "?").join(",")})
        AND claim_key IN (${GEMINI_CLAIM_KEYS.map(() => "?").join(",")})`,
  ).all(...availabilityIds, ...GEMINI_CLAIM_KEYS) as unknown as GeminiEvidenceRow[];
  const rowsByKey = new Map(
    rows.map((row) => [`${row.availability_id}\u0000${row.claim_key}`, row]),
  );

  const refreshedClaimKeys = new Set<string>();
  for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
    for (const claimKey of GEMINI_CLAIM_KEYS) {
      const row = rowsByKey.get(`${modelId}__google\u0000${claimKey}`);
      if (!row) continue;
      const observedAt = Date.parse(row.observed_at);
      if (
        Number.isFinite(observedAt) &&
        observedAt >= startedAt &&
        observedAt <= finishedAt &&
        observedAt + row.freshness_ttl_ms >= finishedAt &&
        isEvaluatedGeminiClaim(row, modelId)
      ) {
        refreshedClaimKeys.add(`${modelId}\u0000${claimKey}`);
      }
    }
  }

  const allRequiredClaimsRefreshed = GEMINI_EVIDENCE_MODEL_IDS.every((modelId) =>
    GEMINI_CLAIM_KEYS.every((claimKey) => refreshedClaimKeys.has(`${modelId}\u0000${claimKey}`)),
  );
  return {
    refreshedClaimCount: refreshedClaimKeys.size,
    allRequiredClaimsRefreshed,
  };
}

/**
 * Returns the most recent freshness checkpoint per collector. For Gemini, the
 * latest run is current only when every configured exact-ID claim was written
 * with an evaluated payload inside that run's timestamps. An explicitly
 * evaluated `unknown` value counts as a claim; a retained older row does not.
 */
export function getLatestCollectorFreshness(): LatestCollectorFreshness[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT cr.collector AS collector_id,
            COALESCE(p.name, cr.collector) AS provider_name,
            MAX(cr.finished_at) AS finished_at
       FROM collector_runs cr
       LEFT JOIN providers p ON p.id = cr.collector
      WHERE cr.status = 'success'
        AND cr.dry_run = 0
        AND cr.finished_at IS NOT NULL
        AND cr.collector <> 'google'
      GROUP BY cr.collector`,
  ).all() as { collector_id: string; provider_name: string; finished_at: string }[];

  const freshness: LatestCollectorFreshness[] = rows.map((row) => ({
    collectorId: row.collector_id,
    providerName: row.provider_name,
    finishedAt: row.finished_at,
    latestRunStatus: "success",
    refreshComplete: true,
    refreshedClaimCount: null,
    requiredClaimCount: null,
  }));

  const latestGeminiRun = db.prepare(
    `SELECT cr.collector AS collector_id,
            COALESCE(p.name, cr.collector) AS provider_name,
            cr.started_at,
            cr.finished_at,
            cr.status,
            cr.error_count
       FROM collector_runs cr
       LEFT JOIN providers p ON p.id = cr.collector
      WHERE cr.collector = 'google'
        AND cr.dry_run = 0
      ORDER BY cr.started_at DESC, cr.finished_at DESC
      LIMIT 1`,
  ).get() as GeminiRunRow | undefined;

  if (latestGeminiRun) {
    const coverage = getGeminiRunClaimCoverage(db, latestGeminiRun);
    const canComplete =
      (latestGeminiRun.status === "success" || latestGeminiRun.status === "partial") &&
      (latestGeminiRun.error_count ?? 0) === 0;
    freshness.push({
      collectorId: latestGeminiRun.collector_id,
      providerName: latestGeminiRun.provider_name,
      finishedAt: latestGeminiRun.finished_at ?? latestGeminiRun.started_at,
      latestRunStatus: latestGeminiRun.status,
      refreshComplete: canComplete && coverage.allRequiredClaimsRefreshed,
      refreshedClaimCount: coverage.refreshedClaimCount,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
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
