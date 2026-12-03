import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { COLLECTOR_STALE_AFTER_MS } from "@/lib/collector-freshness";
import {
  CONSECUTIVE_FAILURE_LIMIT,
  collectorHealthExitCode,
  formatCollectorHealthStatus,
  getCollectorHealthStatuses,
} from "@/lib/collector-health";

const db = getDb();
const NOW = Date.parse("2026-12-03T12:00:00.000Z");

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

describe("collector health", () => {
  beforeEach(() => {
    db.prepare("DELETE FROM collector_runs").run();
  });

  afterEach(() => {
    db.prepare("DELETE FROM collector_runs").run();
  });

  it("returns healthy statuses for recent successful runs and ignores dry-run failures", () => {
    insertRun("health-openrouter", "openrouter", "success", new Date(NOW - 4 * 60 * 60_000).toISOString());
    insertRun("health-google", "google", "success", new Date(NOW - 30 * 60_000).toISOString());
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

    expect(statuses.map(({ id, name, state, lastSuccessAgeLabel }) => ({ id, name, state, lastSuccessAgeLabel }))).toEqual([
      { id: "openrouter", name: "OpenRouter", state: "healthy", lastSuccessAgeLabel: "4 h ago" },
      { id: "google", name: "Google AI (Gemini)", state: "healthy", lastSuccessAgeLabel: "30 min ago" },
      { id: "groq", name: "Groq", state: "healthy", lastSuccessAgeLabel: "5 h ago" },
      { id: "sambanova", name: "SambaNova Cloud", state: "healthy", lastSuccessAgeLabel: "10 min ago" },
    ]);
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
      lastSuccessAgeMinutes: Math.floor((COLLECTOR_STALE_AFTER_MS + 60_000) / 60_000),
      lastSuccessAgeLabel: "6 h ago",
    });
    expect(google).toMatchObject({ state: "stale", healthy: false, lastSuccessAgeLabel: "never" });
    expect(formatCollectorHealthStatus(openrouter!)).toContain("OpenRouter: last successful run 6 h ago");
    expect(formatCollectorHealthStatus(google!)).toContain("Google AI (Gemini): last successful run never");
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
      lastSuccessAgeMinutes: 30,
      lastSuccessAgeLabel: "30 min ago",
    });
    const formattedGoogle = formatCollectorHealthStatus(google!);
    expect(formattedGoogle).toContain(`last ${CONSECUTIVE_FAILURE_LIMIT} non-dry runs failed`);
    expect(formattedGoogle).not.toContain("private collector error detail");
    expect(groq).toMatchObject({ state: "healthy", healthy: true, consecutiveFailures: 0 });
    expect(collectorHealthExitCode(statuses)).toBe(1);
  });
});
