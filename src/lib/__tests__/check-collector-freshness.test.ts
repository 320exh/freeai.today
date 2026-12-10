import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKED_COLLECTORS,
  checkFreshnessDatabase,
  evaluateFreshness,
  openReadOnlyFreshnessDatabase,
  type AvailabilityRoute,
  type ClaimEvidence,
  type CollectorRun,
  type FreshnessSnapshot,
} from "../../../scripts/check-collector-freshness";
import { GEMINI_EVIDENCE_MODEL_IDS } from "../collectors/gemini-evidence";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const SIX_HOURS = 6 * 60 * 60_000;
const TEMP_DIRS: string[] = [];
const FIXTURE_TEMP_ROOT = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "Temp", "opencode")
  : path.join(os.homedir(), "AppData", "Local", "Temp", "opencode");

afterEach(() => {
  for (const directory of TEMP_DIRS.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function emptySnapshot(): FreshnessSnapshot {
  return {
    runs: Object.fromEntries(CHECKED_COLLECTORS.map(({ id }) => [id, null])),
    runHistory: Object.fromEntries(CHECKED_COLLECTORS.map(({ id }) => [id, []])),
    routes: [],
    evidence: [],
  };
}

function run(
  collector: string,
  status: string,
  startedAt = new Date(NOW - 5 * 60_000).toISOString(),
  finishedAt: string | null = new Date(NOW - 4 * 60_000).toISOString(),
  errorCount: number | null = 0,
  id = `${collector}-run`,
): CollectorRun {
  return { id, collector, status, startedAt, finishedAt, errorCount };
}

function googleRoute(modelId: string, isActive = true): AvailabilityRoute {
  return {
    id: `${modelId}__google`,
    modelId,
    providerId: "google",
    isActive,
    dataOrigin: "live_collector",
    collectionMode: "live",
  };
}

function geminiValue(modelId: string, claimKey: string, unknownPrice = false) {
  if (claimKey === "catalog_listing") {
    return { exactModelId: modelId, listed: true, publicDocsMentioned: true };
  }
  if (claimKey === "pricing") {
    return {
      exactModelId: modelId,
      classification: unknownPrice ? "unknown" : "free_tier",
      publishedFreeTier: !unknownPrice,
      pricingModelId: unknownPrice ? null : modelId,
      basis: unknownPrice ? null : "exact_id",
      input: null,
      output: null,
    };
  }
  return {
    exactModelId: modelId,
    status: "current",
    replacementModelId: null,
    shutdownDate: null,
    accessRestriction: null,
  };
}

function claim(
  route: AvailabilityRoute,
  claimKey: string,
  value: Record<string, unknown>,
  observedAt = new Date(NOW - 4 * 30_000).toISOString(),
  freshnessTtlMs: number | null = SIX_HOURS,
): ClaimEvidence {
  return {
    availabilityId: route.id,
    providerId: route.providerId,
    modelId: route.modelId,
    claimKey,
    valueJson: JSON.stringify(value),
    sourceId: "fixture-official-source",
    sourceUrl: "https://example.invalid/official-source",
    observedAt,
    freshnessTtlMs,
  };
}

function completeGeminiPartial(): FreshnessSnapshot {
  const snapshot = emptySnapshot();
  const startedAt = new Date(NOW - 10 * 60_000).toISOString();
  const finishedAt = new Date(NOW - 8 * 60_000).toISOString();
  const observedAt = new Date(NOW - 9 * 60_000).toISOString();
  const partialRun = run("google", "partial", startedAt, finishedAt, 0, "google-partial");
  snapshot.runs.google = partialRun;
  snapshot.runHistory!.google = [partialRun];
  for (const providerId of ["openrouter", "groq", "sambanova"]) {
    const successfulRun = run(providerId, "success", startedAt, finishedAt);
    snapshot.runs[providerId] = successfulRun;
    snapshot.runHistory![providerId] = [successfulRun];
  }

  // The last two configured Gemini routes are intentionally withheld (inactive),
  // but the deployed collector still writes and evaluates evidence for them.
  snapshot.routes = GEMINI_EVIDENCE_MODEL_IDS.map((modelId, index) =>
    googleRoute(modelId, index < GEMINI_EVIDENCE_MODEL_IDS.length - 2),
  );
  snapshot.evidence = snapshot.routes.flatMap((route) =>
    ["catalog_listing", "pricing", "lifecycle"].map((claimKey) => claim(
      route,
      claimKey,
      geminiValue(
        route.modelId,
        claimKey,
        claimKey === "pricing" &&
          (route.modelId === "gemini-3.5-flash" || route.modelId === "gemini-3.7-flash"),
      ),
      observedAt,
    )),
  );
  return snapshot;
}

function provider(report: ReturnType<typeof evaluateFreshness>, id: string) {
  const result = report.providers.find((item) => item.id === id);
  if (!result) throw new Error(`Missing provider result: ${id}`);
  return result;
}

describe("standalone collector freshness checker", () => {
  it("reports a missing non-dry hourly run without inferring provider failure", () => {
    const google = provider(evaluateFreshness(emptySnapshot(), NOW), "google");
    expect(google.runAssessment).toBe("unknown");
    expect(google.state).toBe("warning");
    expect(google.issues.map(({ code }) => code)).toContain("missed_run");
    expect(google.issues.map(({ code }) => code)).not.toContain("run_failed");
  });

  it("distinguishes a recent recorded run failure from a missed run", () => {
    const snapshot = emptySnapshot();
    snapshot.runs.google = run("google", "failed", undefined, undefined, 1);

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("failed");
    expect(google.issues.map(({ code }) => code)).toContain("run_failed");
    expect(google.issues.map(({ code }) => code)).not.toContain("missed_run");
  });

  it("flags a scheduled run at the 90-minute overdue threshold", () => {
    const snapshot = emptySnapshot();
    snapshot.runs.google = run(
      "google",
      "success",
      new Date(NOW - 90 * 60_000).toISOString(),
      new Date(NOW - 89 * 60_000).toISOString(),
    );

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.issues.map(({ code }) => code)).toContain("missed_run");
  });

  it("reports a normal successful scheduled batch as healthy", () => {
    const snapshot = completeGeminiPartial();
    const successfulGeminiRun = { ...snapshot.runs.google!, status: "success" };
    snapshot.runs.google = successfulGeminiRun;
    snapshot.runHistory!.google = [successfulGeminiRun];

    const report = evaluateFreshness(snapshot, NOW);
    expect(report.exitCode).toBe(0);
    expect(report.providers.map(({ id, state }) => ({ id, state }))).toEqual([
      { id: "openrouter", state: "healthy" },
      { id: "google", state: "healthy" },
      { id: "groq", state: "healthy" },
      { id: "sambanova", state: "healthy" },
    ]);
  });

  it("accepts Gemini's complete partial batch, including two explicit unknown prices and withheld routes", () => {
    const google = provider(evaluateFreshness(completeGeminiPartial(), NOW), "google");
    expect(google.runAssessment).toBe("healthy");
    expect(google.state).toBe("healthy");
    expect(google.evidence).toMatchObject({
      routesChecked: 8,
      inactiveRoutesIncluded: 2,
      requiredClaims: 24,
      evaluatedRequiredClaims: 24,
      ambiguousRequiredClaims: 0,
      explicitUnknowns: 2,
    });
    expect(google.issues).toEqual([]);
  });

  it("makes overlapping run-window attribution ambiguous, not a confirmed refresh or provider failure", () => {
    const snapshot = completeGeminiPartial();
    const latest = snapshot.runs.google!;
    const overlapping = run(
      "google",
      "partial",
      new Date(NOW - 20 * 60_000).toISOString(),
      new Date(NOW - 3 * 60_000).toISOString(),
      0,
      "google-overlap",
    );
    snapshot.runHistory!.google = [latest, overlapping];
    const overlapObservedAt = new Date(NOW - 9 * 60_000).toISOString();
    snapshot.evidence = snapshot.evidence.map((item) => ({
      ...item,
      observedAt: overlapObservedAt,
    }));

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("ambiguous");
    expect(google.state).toBe("warning");
    expect(google.evidence.ambiguousRequiredClaims).toBe(24);
    expect(google.evidence.evaluatedRequiredClaims).toBe(0);
    expect(google.issues.map(({ code }) => code)).toContain("run_attribution_ambiguous");
    expect(google.issues.map(({ code }) => code)).not.toContain("run_failed");
    expect(google.issues.map(({ code }) => code)).not.toContain("run_incomplete");
  });

  it("does not count missing or malformed evidence as a complete Gemini partial run", () => {
    const snapshot = completeGeminiPartial();
    snapshot.evidence = snapshot.evidence.filter(
      (item) => !(item.modelId === "gemini-2.5-flash-lite" && item.claimKey === "lifecycle"),
    );

    const google = provider(evaluateFreshness(snapshot, NOW), "google");
    expect(google.runAssessment).toBe("incomplete");
    expect(google.evidence.requiredClaims).toBe(24);
    expect(google.evidence.evaluatedRequiredClaims).toBe(23);
    expect(google.issues.map(({ code }) => code)).toContain("run_incomplete");
    expect(google.issues.map(({ code }) => code)).not.toContain("run_failed");
  });

  it("reports expired, near-expiry, and missing-expiry evidence separately", () => {
    const snapshot = emptySnapshot();
    snapshot.runs.openrouter = run("openrouter", "success");
    const route: AvailabilityRoute = {
      id: "org-model__openrouter",
      modelId: "org-model",
      providerId: "openrouter",
      isActive: true,
      dataOrigin: "production",
      collectionMode: "live",
    };
    snapshot.routes = [route];
    snapshot.evidence = [
      claim(
        route,
        "catalog_listing",
        { exactModelId: route.modelId, listed: true },
        "2026-12-09T05:00:00.000Z",
      ),
      claim(
        route,
        "pricing",
        { exactModelId: route.modelId, classification: "unknown" },
        "2026-12-09T11:00:00.000Z",
        2 * 60 * 60_000,
      ),
      claim(route, "optional_note", { exactModelId: route.modelId }, "2026-12-09T11:00:00.000Z", null),
    ];

    const openrouter = provider(evaluateFreshness(snapshot, NOW), "openrouter");
    expect(openrouter.evidence.expired).toBe(1);
    expect(openrouter.evidence.expiringWithinTwoHours).toBe(1);
    expect(openrouter.evidence.missingExpiry).toBe(1);
    expect(openrouter.issues.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["evidence_expired", "evidence_expiring", "evidence_missing_expiry"]),
    );
  });

  it("reads the deployed schema through a read-only CLI against a temporary fixture", () => {
    mkdirSync(FIXTURE_TEMP_ROOT, { recursive: true });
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
        is_active INTEGER DEFAULT 0, data_origin TEXT, collection_mode TEXT
      );
      CREATE TABLE availability_claim_evidence (
        availability_id TEXT NOT NULL, claim_key TEXT NOT NULL,
        value_json TEXT NOT NULL, source_id TEXT, source_url TEXT NOT NULL,
        observed_at TEXT NOT NULL, freshness_ttl_ms INTEGER NOT NULL,
        PRIMARY KEY (availability_id, claim_key)
      );
    `);
    const insertProvider = fixtureDb.prepare("INSERT INTO providers (id, name) VALUES (?, ?)");
    for (const { id, name } of CHECKED_COLLECTORS) insertProvider.run(id, name);
    const insertRun = fixtureDb.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, error_count)
       VALUES (?, ?, ?, ?, ?, 0, 0)`,
    );
    insertRun.run("google-fixture", "google", startedAt, finishedAt, "partial");
    for (const collectorId of ["openrouter", "groq", "sambanova"]) {
      insertRun.run(`${collectorId}-fixture`, collectorId, startedAt, finishedAt, "success");
    }
    fixtureDb.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, error_count)
       VALUES ('google-dry-fixture', 'google', ?, ?, 'failed', 1, 1)`,
    ).run(new Date(fixtureNow - 60_000).toISOString(), new Date(fixtureNow - 59_000).toISOString());

    const insertRoute = fixtureDb.prepare(
      `INSERT INTO availability
        (id, model_id, provider_id, is_active, data_origin, collection_mode)
       VALUES (?, ?, 'google', ?, 'live_collector', 'live')`,
    );
    const insertEvidence = fixtureDb.prepare(
      `INSERT INTO availability_claim_evidence
        (availability_id, claim_key, value_json, source_id, source_url, observed_at, freshness_ttl_ms)
       VALUES (?, ?, ?, 'fixture-source', 'https://example.invalid/source', ?, ?)`,
    );
    for (const [index, modelId] of GEMINI_EVIDENCE_MODEL_IDS.entries()) {
      const availabilityId = `${modelId}__google`;
      insertRoute.run(availabilityId, modelId, index < 6 ? 1 : 0);
      for (const claimKey of ["catalog_listing", "pricing", "lifecycle"]) {
        const unknownPrice = claimKey === "pricing" &&
          (modelId === "gemini-3.5-flash" || modelId === "gemini-3.7-flash");
        insertEvidence.run(
          availabilityId,
          claimKey,
          JSON.stringify(geminiValue(modelId, claimKey, unknownPrice)),
          observedAt,
          SIX_HOURS,
        );
      }
    }
    fixtureDb.close();

    const report = checkFreshnessDatabase(databasePath, fixtureNow);
    expect(provider(report, "google")).toMatchObject({
      runAssessment: "healthy",
      evidence: {
        routesChecked: 8,
        inactiveRoutesIncluded: 2,
        requiredClaims: 24,
        evaluatedRequiredClaims: 24,
        explicitUnknowns: 2,
      },
    });

    const cli = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/check-collector-freshness.ts", "--db", databasePath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(cli.status, `${cli.stdout}\n${cli.stderr}`).toBe(0);
    expect(JSON.parse(cli.stdout).providers.find((item: { id: string }) => item.id === "google"))
      .toMatchObject({ runAssessment: "healthy", state: "healthy" });

    const readOnlyDb = openReadOnlyFreshnessDatabase(databasePath);
    try {
      expect(() => readOnlyDb.prepare("DELETE FROM collector_runs").run()).toThrow();
      expect(readOnlyDb.prepare("SELECT COUNT(*) AS count FROM collector_runs WHERE dry_run = 0").get())
        .toMatchObject({ count: 4 });
    } finally {
      readOnlyDb.close();
    }
  });
});
