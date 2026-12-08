export const EVIDENCE_EXPIRY_WARNING_MS = 60 * 60 * 1000;

export interface CollectorEvidenceExpectation {
  exactModelIds: string[];
  claimKeys: string[];
}

export interface ExpectedEvidenceClaim {
  availabilityId: string;
  exactModelId: string;
  claimKey: string;
}

export interface StoredClaimEvidence {
  valueJson: string;
  sourceId: string | null;
  sourceUrl: string;
  observedAt: string;
  freshnessTtlMs: number;
}

export type ExactClaimState = "missing" | "stale" | "unevaluated" | "fresh" | "fresh_unknown";

export interface CollectorEvidenceCoverage {
  requiredClaimCount: number;
  refreshedClaimCount: number;
  missingClaimCount: number;
  staleClaimCount: number;
  unevaluatedClaimCount: number;
  freshUnknownClaimCount: number;
  expiringSoonClaimCount: number;
  complete: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isKnownGeminiClaim(claimKey: string, value: Record<string, unknown>): boolean {
  switch (claimKey) {
    case "catalog_listing":
      return typeof value.listed === "boolean" && typeof value.publicDocsMentioned === "boolean";
    case "pricing": {
      const classification = value.classification;
      if (
        !["free_tier", "free_tier_via_redirect", "paid", "unknown"].includes(String(classification)) ||
        typeof value.publishedFreeTier !== "boolean"
      ) {
        return false;
      }
      return classification === "free_tier" || classification === "free_tier_via_redirect"
        ? value.publishedFreeTier
        : !value.publishedFreeTier;
    }
    case "lifecycle":
      return [
        "current",
        "current_restricted",
        "scheduled_shutdown",
        "deprecated_alias",
        "shutdown",
        "unknown",
      ].includes(String(value.status));
    default:
      return false;
  }
}

function isEvaluatedClaim(
  collectorId: string,
  claimKey: string,
  value: Record<string, unknown>,
): boolean {
  if (collectorId === "google") return isKnownGeminiClaim(claimKey, value);

  if (claimKey === "catalog_listing") {
    if (typeof value.listed !== "boolean") return false;
    return collectorId !== "groq" || typeof value.active === "boolean";
  }

  if (collectorId === "openrouter" && claimKey === "pricing") {
    return ["zero_cost_inference", "free_tier", "paid", "unknown"].includes(String(value.classification)) &&
      Object.hasOwn(value, "reportedPrices");
  }

  if (collectorId === "groq" && claimKey === "free_plan_inclusion") {
    return typeof value.included === "boolean" &&
      (value.rateLimits === null || isRecord(value.rateLimits));
  }

  if (collectorId === "sambanova") {
    switch (claimKey) {
      case "free_plan_inclusion":
        return typeof value.included === "boolean" &&
          (!value.included || isRecord(value.rateLimits));
      case "preview_restriction":
      case "capacity_restriction":
        return ["confirmed", "unknown"].includes(String(value.status));
      case "account_eligibility":
        return value.status === "unknown" && value.evaluation === "checked";
      case "pricing":
        return value.classification === "unknown" && value.evaluation === "checked";
      default:
        return false;
    }
  }

  return false;
}

function isExplicitUnknown(collectorId: string, claimKey: string, value: Record<string, unknown>): boolean {
  if (collectorId === "google") {
    return (claimKey === "pricing" && value.classification === "unknown") ||
      (claimKey === "lifecycle" && value.status === "unknown");
  }
  if (collectorId === "openrouter") {
    return claimKey === "pricing" && value.classification === "unknown";
  }
  if (collectorId === "sambanova") {
    return ((claimKey === "preview_restriction" || claimKey === "capacity_restriction" ||
      claimKey === "account_eligibility") && value.status === "unknown") ||
      (claimKey === "pricing" && value.classification === "unknown");
  }
  return false;
}

export function classifyExactClaim(
  collectorId: string,
  expected: ExpectedEvidenceClaim,
  row: StoredClaimEvidence | undefined,
  timing: { startedAt: string; finishedAt: string },
  now: number,
): { state: ExactClaimState; expiresAt: number | null } {
  if (!row) return { state: "missing", expiresAt: null };

  let value: unknown;
  try {
    value = JSON.parse(row.valueJson) as unknown;
  } catch {
    return { state: "unevaluated", expiresAt: null };
  }
  if (!isRecord(value) || value.exactModelId !== expected.exactModelId ||
      !isEvaluatedClaim(collectorId, expected.claimKey, value)) {
    return { state: "unevaluated", expiresAt: null };
  }

  const observedAt = Date.parse(row.observedAt);
  const startedAt = Date.parse(timing.startedAt);
  const finishedAt = Date.parse(timing.finishedAt);
  if (
    !row.sourceId ||
    !row.sourceUrl ||
    !Number.isFinite(observedAt) ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(finishedAt) ||
    row.freshnessTtlMs <= 0
  ) {
    return { state: "unevaluated", expiresAt: null };
  }

  const expiresAt = observedAt + row.freshnessTtlMs;
  if (
    observedAt < startedAt ||
    observedAt > finishedAt ||
    expiresAt < finishedAt ||
    expiresAt <= now
  ) {
    return { state: "stale", expiresAt };
  }

  return {
    state: isExplicitUnknown(collectorId, expected.claimKey, value) ? "fresh_unknown" : "fresh",
    expiresAt,
  };
}

export function summarizeCollectorEvidence(
  collectorId: string,
  expectations: readonly ExpectedEvidenceClaim[],
  evidenceByKey: ReadonlyMap<string, StoredClaimEvidence>,
  timing: { startedAt: string; finishedAt: string },
  now: number,
): CollectorEvidenceCoverage {
  let refreshedClaimCount = 0;
  let missingClaimCount = 0;
  let staleClaimCount = 0;
  let unevaluatedClaimCount = 0;
  let freshUnknownClaimCount = 0;
  let expiringSoonClaimCount = 0;

  for (const expected of expectations) {
    const row = evidenceByKey.get(`${expected.availabilityId}\u0000${expected.claimKey}`);
    const result = classifyExactClaim(collectorId, expected, row, timing, now);
    switch (result.state) {
      case "missing":
        missingClaimCount++;
        break;
      case "stale":
        staleClaimCount++;
        break;
      case "unevaluated":
        unevaluatedClaimCount++;
        break;
      case "fresh":
        refreshedClaimCount++;
        break;
      case "fresh_unknown":
        refreshedClaimCount++;
        freshUnknownClaimCount++;
        break;
    }
    if (
      (result.state === "fresh" || result.state === "fresh_unknown") &&
      result.expiresAt != null &&
      result.expiresAt - now <= EVIDENCE_EXPIRY_WARNING_MS
    ) {
      expiringSoonClaimCount++;
    }
  }

  const requiredClaimCount = expectations.length;
  return {
    requiredClaimCount,
    refreshedClaimCount,
    missingClaimCount,
    staleClaimCount,
    unevaluatedClaimCount,
    freshUnknownClaimCount,
    expiringSoonClaimCount,
    complete: missingClaimCount === 0 && staleClaimCount === 0 && unevaluatedClaimCount === 0,
  };
}

export type CollectorNotificationState = "healthy" | "warning" | "failure";
export type CollectorNotificationTransition = "warning" | "failure" | "recovery" | null;

/** Pure transition logic for an external notifier; this module stores no state. */
export function collectorNotificationTransition(
  previous: CollectorNotificationState | null,
  current: CollectorNotificationState,
): CollectorNotificationTransition {
  if (previous === current) return null;
  if (current === "healthy") return previous && previous !== "healthy" ? "recovery" : null;
  if (current === "failure") return previous === "failure" ? null : "failure";
  return previous === "healthy" || previous === null ? "warning" : null;
}
