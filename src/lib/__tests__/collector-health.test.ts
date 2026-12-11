import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { COLLECTOR_STALE_AFTER_MS } from "@/lib/collector-freshness";
import {
  CONSECUTIVE_FAILURE_LIMIT,
  collectorHealthExitCode,
  formatCollectorHealthStatus,
  getCollectorHealthStatuses,
} from "@/lib/collector-health";
import { GEMINI_CLAIM_TTL_MS, GEMINI_EVIDENCE_MODEL_IDS } from "@/lib/collectors/gemini-evidence";

const db = getDb();
const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const GEMINI_REQUIRED_CLAIM_COUNT = GEMINI_EVIDENCE_MODEL_IDS.length * 3;

function insertRun(
  id: string,
  collector: string,
  status: string,
  startedAt: string,
  options: { dryRun?: boolean; finishedAt?: string | null } = {},
) {
  db.prepare(
    `INSERT INTO collector_runs
      (id, collector, started_at, finished_at, status, dry_run, error_message)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    collector,
    startedAt,
    options.finishedAt === undefined ? startedAt : options.finishedAt,
    status,
    options.dryRun ? 1 : 0,
    "private collector error detail",
  );
}

function insertGeminiClaims(observedAt: string, omittedClaim?: { modelId: string; claimKey: string }) {
  const insert = db.prepare(
    `INSERT INTO availability_claim_evidence
      (availability_id, claim_key, value_json, source_id, source_url, observed_at, freshness_ttl_ms, confidence)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'verified')`,
  );
  for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
    const availabilityId = `${modelId}__google`;
    const pricingClassification = modelId === "gemini-3.5-flash" || modelId === "gemini-3.7-flash"
      ? "unknown"
      : "free_tier";
    const claims = [
      ["catalog_listing", { exactModelId: modelId, listed: false, publicDocsMentioned: false }],
      ["pricing", { exactModelId: modelId, classification: pricingClassification, publishedFreeTier: pricingClassification !== "unknown" }],
      ["lifecycle", { exactModelId: modelId, status: "current" }],
    ] as const;
    for (const [claimKey, value] of claims) {
      if (omittedClaim?.modelId === modelId && omittedClaim.claimKey === claimKey) continue;
      insert.run(
        availabilityId,
        claimKey,
        JSON.stringify(value),
        "mock-gemini-source",
        "https://example.com/gemini",
        observedAt,
        GEMINI_CLAIM_TTL_MS,
      );
    }
  }
}

describe("collector health", () => {
  beforeEach(() => {
    db.prepare("DELETE FROM collector_runs").run();
    db.prepare("DELETE FROM availability_claim_evidence WHERE source_id = 'mock-gemini-source'").run();
  });

  afterEach(() => {
    db.prepare("DELETE FROM collector_runs").run();
    db.prepare("DELETE FROM availability_claim_evidence WHERE source_id = 'mock-gemini-source'").run();
  });

  it("returns healthy statuses for fresh collectors and ignores dry-run failures", () => {
    insertRun("health-openrouter", "openrouter", "success", new Date(NOW - 4 * 60 * 60_000).toISOString());
    const googleFinishedAt = new Date(NOW - 30 * 60_000).toISOString();
    insertRun("health-google", "google", "partial", googleFinishedAt);
    insertGeminiClaims(googleFinishedAt);
    insertRun("health-groq", "groq", "success", new Date(NOW - 5 * 60 * 60_000).toISOString());
    insertRun("health-sambanova", "sambanova", "success", new Date(NOW - 10 * 60_000).toISOString());
    for (let i = 0; i < CONSECUTIVE_FAILURE_LIMIT; i++) {
      insertRun(
        `health-google-dry-${i}`,
        "google",
        "failed",
        new Date(NOW - i * 60_000).toISOString(),
        { dryRun: true },
      );
    }

    const statuses = getCollectorHealthStatuses(NOW);

    expect(statuses.map(({ id, name, state, lastRefreshAgeLabel }) => ({ id, name, state, lastRefreshAgeLabel }))).toEqual([
      { id: "openrouter", name: "OpenRouter", state: "healthy", lastRefreshAgeLabel: "4 h ago" },
      { id: "google", name: "Google AI (Gemini)", state: "healthy", lastRefreshAgeLabel: "30 min ago" },
      { id: "groq", name: "Groq", state: "healthy", lastRefreshAgeLabel: "5 h ago" },
      { id: "sambanova", name: "SambaNova Cloud", state: "healthy", lastRefreshAgeLabel: "10 min ago" },
    ]);
    expect(statuses.find(({ id }) => id === "google")).toMatchObject({
      refreshComplete: true,
      refreshedClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
    });
    expect(formatCollectorHealthStatus(statuses.find(({ id }) => id === "google")!)).toContain("complete evidence refresh");
    expect(collectorHealthExitCode(statuses)).toBe(0);
    expect(statuses.map(formatCollectorHealthStatus).join("\n")).not.toContain("private collector error detail");
  });

  it("marks a collector stale when its last successful run exceeds six hours or is missing", () => {
    insertRun(
      "health-old-openrouter",
      "openrouter",
      "success",
      new Date(NOW - COLLECTOR_STALE_AFTER_MS - 60_000).toISOString(),
    );

    const statuses = getCollectorHealthStatuses(NOW);
    const openrouter = statuses.find(({ id }) => id === "openrouter");
    const google = statuses.find(({ id }) => id === "google");

    expect(openrouter).toMatchObject({
      state: "stale",
      healthy: false,
      lastRefreshAgeMinutes: Math.floor((COLLECTOR_STALE_AFTER_MS + 60_000) / 60_000),
      lastRefreshAgeLabel: "6 h ago",
    });
    expect(google).toMatchObject({ state: "stale", healthy: false, lastRefreshAgeLabel: "never" });
    expect(formatCollectorHealthStatus(openrouter!)).toContain("OpenRouter: last successful run 6 h ago");
    expect(formatCollectorHealthStatus(google!)).toContain("Google AI (Gemini): no evidence refresh recorded never");
    expect(collectorHealthExitCode(statuses)).toBe(1);
  });

  it("fails health after three consecutive non-dry failures and lets a partial run break the streak", () => {
    insertRun("health-google-success", "google", "success", new Date(NOW - 30 * 60_000).toISOString());
    for (let i = 1; i <= CONSECUTIVE_FAILURE_LIMIT; i++) {
      insertRun(
        `health-google-failed-${i}`,
        "google",
        "failed",
        new Date(NOW - i * 60_000).toISOString(),
      );
    }
    insertRun("health-google-dry-failed", "google", "failed", new Date(NOW - 10_000).toISOString(), { dryRun: true });

    insertRun("health-groq-success", "groq", "success", new Date(NOW - 20 * 60_000).toISOString());
    insertRun("health-groq-failed-1", "groq", "failed", new Date(NOW - 2 * 60_000).toISOString());
    insertRun("health-groq-failed-2", "groq", "failed", new Date(NOW - 3 * 60_000).toISOString());
    insertRun("health-groq-partial", "groq", "partial", new Date(NOW - 1 * 60_000).toISOString());

    const statuses = getCollectorHealthStatuses(NOW);
    const google = statuses.find(({ id }) => id === "google");
    const groq = statuses.find(({ id }) => id === "groq");

    expect(google).toMatchObject({
      state: "failing",
      healthy: false,
      consecutiveFailures: CONSECUTIVE_FAILURE_LIMIT,
      lastRefreshAgeMinutes: 1,
      lastRefreshAgeLabel: "1 min ago",
    });
    const formattedGoogle = formatCollectorHealthStatus(google!);
    expect(formattedGoogle).toContain(`last ${CONSECUTIVE_FAILURE_LIMIT} non-dry runs failed`);
    expect(formattedGoogle).not.toContain("private collector error detail");
    expect(groq).toMatchObject({ state: "healthy", healthy: true, consecutiveFailures: 0 });
    expect(collectorHealthExitCode(statuses)).toBe(1);
  });

  it("rejects a refresh when one claim for the newly configured model is missing", () => {
    const startedAt = new Date(NOW - 30 * 60_000).toISOString();
    insertRun("health-google-incomplete", "google", "partial", startedAt);
    insertGeminiClaims(startedAt, { modelId: "gemini-3.8-flash", claimKey: "pricing" });
    db.prepare(
      `INSERT INTO availability_claim_evidence
        (availability_id, claim_key, value_json, source_id, source_url, observed_at, freshness_ttl_ms, confidence)
       VALUES (?, 'catalog_listing', ?, 'mock-gemini-source', 'https://example.com/gemini', ?, ?, 'verified')`,
    ).run(
      "gemini-not-in-required-set__google",
      JSON.stringify({
        exactModelId: "gemini-not-in-required-set",
        listed: false,
        publicDocsMentioned: false,
      }),
      startedAt,
      GEMINI_CLAIM_TTL_MS,
    );
    const totalEvidenceRows = db.prepare(
      "SELECT COUNT(*) AS count FROM availability_claim_evidence WHERE source_id = 'mock-gemini-source'",
    ).get() as { count: number };
    expect(totalEvidenceRows.count).toBe(GEMINI_REQUIRED_CLAIM_COUNT);

    const google = getCollectorHealthStatuses(NOW).find(({ id }) => id === "google")!;

    expect(google).toMatchObject({
      state: "stale",
      healthy: false,
      latestRunStatus: "partial",
      refreshComplete: false,
      refreshedClaimCount: GEMINI_REQUIRED_CLAIM_COUNT - 1,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
    });
    expect(formatCollectorHealthStatus(google)).toContain("partial evidence refresh incomplete");
    expect(formatCollectorHealthStatus(google)).toContain(
      `${GEMINI_REQUIRED_CLAIM_COUNT - 1}/${GEMINI_REQUIRED_CLAIM_COUNT} required claims refreshed`,
    );
  });
});
