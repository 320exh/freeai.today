import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkFreshnessDatabase,
  evaluateFreshness,
  openReadOnlyFreshnessDatabase,
  type AvailabilityRoute,
  type ClaimEvidence,
  type CollectorRun,
  type FreshnessSnapshot,
} from "../../../scripts/check-collector-freshness";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const TEMP_DIRS: string[] = [];
const SIX_HOURS = 6 * 60 * 60 * 1000;
const FIXTURE_TEMP_ROOT = os.tmpdir();

afterEach(() => {
  for (const directory of TEMP_DIRS.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function emptySnapshot(): FreshnessSnapshot {
  return {
    runs: {},
    routes: [],
    evidence: [],
  };
}

function run(
  collector: string,
  status: string,
  startedAt = "2026-12-09T11:00:00.000Z",
  finishedAt: string | null = "2026-12-09T11:05:00.000Z",
  errorCount: number | null = 0,
): CollectorRun {
  return {
    id: `${collector}-run`,
    collector,
    status,
    startedAt,
    finishedAt,
    errorCount,
  };
}

function googleRoute(isActive = true): AvailabilityRoute {
  return {
    id: "gemini-2.5-flash__google",
    modelId: "gemini-2.5-flash",
    providerId: "google",
    isActive,
    dataOrigin: "live_collector",
    collectionMode: "live",
  };
}

function claim(
  claimKey: string,
  value: Record<string, unknown>,
  observedAt = "2026-12-09T11:02:00.000Z",
  freshnessTtlMs: number | null = SIX_HOURS,
  route = googleRoute(),
): ClaimEvidence {
  return {
    availabilityId: route.id,
    providerId: route.providerId,
    modelId: route.modelId,
    claimKey,
    valueJson: JSON.stringify(value),
    observedAt,
    freshnessTtlMs,
  };
}

function provider(report: ReturnType<typeof evaluateFreshness>, id: string) {
  const result = report.providers.find((item) => item.id === id);
  if (!result) throw new Error(`Missing provider result: ${id}`);
  return result;
}

describe("standalone collector freshness checker", () => {
  it("flags a provider with no recorded run as missed", () => {
    const report = evaluateFreshness(emptySnapshot(), NOW);
    const google = provider(report, "google");

    expect(report.exitCode).toBe(1);
    expect(google.issues.map((issue) => issue.code)).toContain("missed_run");
  });

  it("distinguishes a recent failed run from an overdue run", () => {
    const snapshot = emptySnapshot();
    snapshot.runs.google = run(
      "google",
      "failed",
      "2026-12-09T11:50:00.000Z",
      "2026-12-09T11:51:00.000Z",
      1,
    );

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("failed");
    expect(google.issues.map((issue) => issue.code)).toContain("run_failed");
    expect(google.issues.map((issue) => issue.code)).not.toContain("missed_run");
  });

  it("flags an hourly run at the 90-minute overdue threshold", () => {
    const snapshot = emptySnapshot();
    snapshot.runs.google = run(
      "google",
      "success",
      "2026-12-09T10:30:00.000Z",
      "2026-12-09T10:31:00.000Z",
    );

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.issues.map((issue) => issue.code)).toContain("missed_run");
  });

  it("does not treat zero errors as proof a partial run evaluated required claims", () => {
    const route = googleRoute();
    const snapshot = emptySnapshot();
    snapshot.runs.google = run("google", "partial");
    snapshot.routes = [route];
    snapshot.evidence = [
      claim("catalog_listing", { exactModelId: route.modelId, listed: true }),
      claim("pricing", { exactModelId: route.modelId, status: "unknown" }),
    ];

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("incomplete");
    expect(google.evidence.missingExpiry).toBe(1);
    expect(google.issues.map((issue) => issue.code)).toContain("evidence_missing_expiry");
    expect(google.issues.find((issue) => issue.code === "run_incomplete")?.samples)
      .toContainEqual(expect.objectContaining({ claimKey: "lifecycle" }));
  });

  it("counts fresh explicit unknown claims as evaluated for a partial run", () => {
    const route = googleRoute();
    const snapshot = emptySnapshot();
    snapshot.runs.google = run("google", "partial");
    snapshot.routes = [route];
    snapshot.evidence = [
      claim("catalog_listing", { exactModelId: route.modelId, listed: true }),
      claim("pricing", { exactModelId: route.modelId, status: "unknown" }),
      claim("lifecycle", { exactModelId: route.modelId, status: "unknown" }),
    ];

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("healthy");
    expect(google.state).toBe("healthy");
    expect(google.evidence.explicitUnknowns).toBe(2);
    expect(google.issues).toEqual([]);
  });

  it("reports expired, near-expiry, and unexpiring claim evidence separately", () => {
    const route = {
      ...googleRoute(),
      providerId: "openrouter",
      id: "openrouter__org/model__openrouter",
      modelId: "openrouter__org/model",
    };
    const snapshot = emptySnapshot();
    snapshot.runs.openrouter = run("openrouter", "success");
    snapshot.routes = [route];
    snapshot.evidence = [
      {
        availabilityId: route.id,
        providerId: route.providerId,
        modelId: route.modelId,
        claimKey: "catalog_listing",
        valueJson: JSON.stringify({ exactModelId: "org/model", listed: true }),
        observedAt: "2026-12-09T05:00:00.000Z",
        freshnessTtlMs: SIX_HOURS,
      },
      {
        availabilityId: route.id,
        providerId: route.providerId,
        modelId: route.modelId,
        claimKey: "pricing",
        valueJson: JSON.stringify({ exactModelId: "org/model", classification: "unknown" }),
        observedAt: "2026-12-09T11:00:00.000Z",
        freshnessTtlMs: null,
      },
      {
        availabilityId: route.id,
        providerId: route.providerId,
        modelId: route.modelId,
        claimKey: "optional_claim",
        valueJson: "{}",
        observedAt: "2026-12-09T11:00:00.000Z",
        freshnessTtlMs: 3 * 60 * 60 * 1000,
      },
    ];

    const openrouter = provider(evaluateFreshness(snapshot, NOW), "openrouter");
    expect(openrouter.evidence.expired).toBe(1);
    expect(openrouter.evidence.expiringWithinTwoHours).toBe(1);
    expect(openrouter.evidence.missingExpiry).toBe(1);
    expect(openrouter.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "evidence_expired",
        "evidence_expiring",
        "evidence_missing_expiry",
      ]),
    );
  });

  it("opens a fixture SQLite database read-only and evaluates its records", () => {
    const directory = mkdtempSync(path.join(FIXTURE_TEMP_ROOT, "freeai-freshness-"));
    TEMP_DIRS.push(directory);
    const databasePath = path.join(directory, "fixture.sqlite");
    const fixtureNow = Date.now();
    const startedAt = new Date(fixtureNow - 5 * 60_000).toISOString();
    const finishedAt = new Date(fixtureNow - 4 * 60_000).toISOString();
    const observedAt = new Date(fixtureNow - 4 * 60_000).toISOString();
    const fixtureDb = new DatabaseSync(databasePath);
    fixtureDb.exec(`
      CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE collector_runs (
        id TEXT PRIMARY KEY, collector TEXT NOT NULL, started_at TEXT NOT NULL,
        finished_at TEXT, status TEXT NOT NULL, dry_run INTEGER DEFAULT 0,
        error_count INTEGER DEFAULT 0
      );
      CREATE TABLE availability (
        id TEXT PRIMARY KEY, model_id TEXT NOT NULL, provider_id TEXT NOT NULL,
        is_active INTEGER DEFAULT 1, data_origin TEXT, collection_mode TEXT
      );
      CREATE TABLE availability_claim_evidence (
        availability_id TEXT NOT NULL, claim_key TEXT NOT NULL, value_json TEXT NOT NULL,
        observed_at TEXT NOT NULL, freshness_ttl_ms INTEGER NOT NULL,
        PRIMARY KEY (availability_id, claim_key)
      );
    `);
    fixtureDb.prepare("INSERT INTO providers (id, name) VALUES (?, ?)").run(
      "google",
      "Google Gemini / AI Studio",
    );
    const insertRun = fixtureDb.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, error_count)
       VALUES (?, ?, ?, ?, ?, 0, 0)`,
    );
    insertRun.run(
      "google-fixture",
      "google",
      startedAt,
      finishedAt,
      "partial",
    );
    for (const collector of ["openrouter", "groq", "sambanova"]) {
      insertRun.run(
        `${collector}-fixture`,
        collector,
        startedAt,
        finishedAt,
        "success",
      );
    }
    fixtureDb.prepare(
      `INSERT INTO availability
        (id, model_id, provider_id, is_active, data_origin, collection_mode)
       VALUES (?, ?, ?, 1, 'live_collector', 'live')`,
    ).run("gemini-2.5-flash__google", "gemini-2.5-flash", "google");
    fixtureDb.prepare(
      `INSERT INTO availability
        (id, model_id, provider_id, is_active, data_origin, collection_mode)
       VALUES (?, ?, ?, 1, 'live_collector', 'live')`,
    ).run("gemini-3.8-flash__google", "gemini-3.8-flash", "google");
    const insertEvidence = fixtureDb.prepare(
      `INSERT INTO availability_claim_evidence
        (availability_id, claim_key, value_json, observed_at, freshness_ttl_ms)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const [modelId, claims] of [
      ["gemini-2.5-flash", [
        ["catalog_listing", { exactModelId: "gemini-2.5-flash", listed: true }],
        ["pricing", { exactModelId: "gemini-2.5-flash", status: "unknown" }],
        ["lifecycle", { exactModelId: "gemini-2.5-flash", status: "unknown" }],
      ]],
      ["gemini-3.8-flash", [
        ["catalog_listing", { exactModelId: "gemini-3.8-flash", listed: true, publicDocsMentioned: true }],
        ["pricing", { exactModelId: "gemini-3.8-flash", classification: "free_tier", publishedFreeTier: true }],
        ["lifecycle", { exactModelId: "gemini-3.8-flash", status: "current" }],
      ]],
    ] as const) {
      for (const [key, value] of claims) {
        insertEvidence.run(
          `${modelId}__google`,
          key,
          JSON.stringify(value),
          observedAt,
          SIX_HOURS,
        );
      }
    }
    fixtureDb.close();

    const report = checkFreshnessDatabase(databasePath, fixtureNow);
    const google = provider(report, "google");
    expect(google.runAssessment).toBe("healthy");
    expect(google.evidence.explicitUnknowns).toBe(2);
    expect(google.evidence.checkedClaims).toBe(6);
    expect(google.issues).toEqual([]);

    const cli = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/check-collector-freshness.ts", "--db", databasePath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(cli.status, "freshness CLI exits successfully for fixture").toBe(0);
    expect(JSON.parse(cli.stdout).providers.find((item: { id: string }) => item.id === "google"))
      .toMatchObject({ runAssessment: "healthy", state: "healthy", evidence: { checkedClaims: 6 } });

    const readOnlyDb = openReadOnlyFreshnessDatabase(databasePath);
    try {
      expect(() =>
        readOnlyDb.prepare("DELETE FROM collector_runs").run(),
      ).toThrow();
    } finally {
      readOnlyDb.close();
    }
  });
});
