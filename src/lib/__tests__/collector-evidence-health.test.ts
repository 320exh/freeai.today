import { describe, expect, it } from "vitest";
import {
  collectorNotificationTransition,
  summarizeCollectorEvidence,
  type ExpectedEvidenceClaim,
  type StoredClaimEvidence,
} from "@/lib/collector-evidence-health";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const STARTED_AT = new Date(NOW - 5 * 60 * 60_000 - 15 * 60_000).toISOString();
const FINISHED_AT = new Date(NOW - 5 * 60 * 60_000 - 10 * 60_000).toISOString();
const TIMING = { startedAt: STARTED_AT, finishedAt: FINISHED_AT };

function evidence(
  exactModelId: string,
  status: string,
  observedAt = STARTED_AT,
  freshnessTtlMs = 6 * 60 * 60_000,
): StoredClaimEvidence {
  return {
    valueJson: JSON.stringify({ exactModelId, status }),
    sourceId: "fixture-source",
    sourceUrl: "https://example.com/catalog",
    observedAt,
    freshnessTtlMs,
  };
}

describe("exact-ID evidence freshness", () => {
  it("distinguishes missing, stale, unevaluated, and fresh explicit unknown evidence", () => {
    const expected: ExpectedEvidenceClaim[] = [
      { availabilityId: "missing__google", exactModelId: "missing", claimKey: "lifecycle" },
      { availabilityId: "stale__google", exactModelId: "stale", claimKey: "lifecycle" },
      { availabilityId: "unevaluated__google", exactModelId: "unevaluated", claimKey: "lifecycle" },
      { availabilityId: "unknown__google", exactModelId: "unknown", claimKey: "lifecycle" },
      { availabilityId: "current__google", exactModelId: "current", claimKey: "lifecycle" },
    ];
    const evidenceByKey = new Map<string, StoredClaimEvidence>([
      [
        "stale__google\u0000lifecycle",
        evidence("stale", "current", new Date(NOW - 7 * 60 * 60_000).toISOString()),
      ],
      ["unevaluated__google\u0000lifecycle", evidence("unevaluated", "not-a-lifecycle-status")],
      ["unknown__google\u0000lifecycle", evidence("unknown", "unknown")],
      ["current__google\u0000lifecycle", evidence("current", "current")],
    ]);

    expect(summarizeCollectorEvidence(
      "google",
      expected,
      evidenceByKey,
      TIMING,
      NOW,
    )).toEqual({
      requiredClaimCount: 5,
      refreshedClaimCount: 2,
      missingClaimCount: 1,
      staleClaimCount: 1,
      unevaluatedClaimCount: 1,
      freshUnknownClaimCount: 1,
      expiringSoonClaimCount: 2,
      complete: false,
    });
  });

  it("deduplicates failure and recovery notifications by state transition", () => {
    expect(collectorNotificationTransition(null, "failure")).toBe("failure");
    expect(collectorNotificationTransition("failure", "failure")).toBeNull();
    expect(collectorNotificationTransition("failure", "healthy")).toBe("recovery");
    expect(collectorNotificationTransition("healthy", "healthy")).toBeNull();
    expect(collectorNotificationTransition("healthy", "warning")).toBe("warning");
  });
});
