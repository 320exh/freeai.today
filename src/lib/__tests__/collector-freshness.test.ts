import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DataBanner } from "@/components/DataBanner";
import { getDb } from "@/lib/db";
import { getLatestSuccessfulCollectorRuns } from "@/lib/queries";
import { COLLECTOR_STALE_AFTER_MS, getCollectionAge } from "@/lib/collector-freshness";

describe("collector freshness", () => {
  afterEach(() => {
    getDb().prepare("DELETE FROM collector_runs").run();
  });

  it("formats collection ages and warns at the six-hour threshold", () => {
    const now = Date.parse("2026-12-03T12:00:00.000Z");

    expect(getCollectionAge(new Date(now - 30 * 60_000).toISOString(), now)).toEqual({
      label: "30 min ago",
      isStale: false,
    });
    expect(getCollectionAge(new Date(now - 2 * 60 * 60_000).toISOString(), now)).toEqual({
      label: "2 h ago",
      isStale: false,
    });
    expect(getCollectionAge(new Date(now - COLLECTOR_STALE_AFTER_MS).toISOString(), now)).toEqual({
      label: "6 h ago",
      isStale: true,
    });
    expect(getCollectionAge("not-a-timestamp", now)).toEqual({ label: "unknown", isStale: true });
  });

  it("returns only the latest fully successful non-dry-run time per provider", () => {
    const db = getDb();
    db.prepare("DELETE FROM collector_runs").run();
    const insert = db.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, error_message, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertRun = (
      id: string,
      collector: string,
      finishedAt: string,
      status: string,
      dryRun = 0,
    ) => insert.run(
      id,
      collector,
      finishedAt,
      finishedAt,
      status,
      dryRun,
      "private error detail",
      "private run summary",
    );

    insertRun("google-old", "google", "2026-12-01T10:00:00.000Z", "success");
    insertRun("google-new", "google", "2026-12-02T10:00:00.000Z", "success");
    insertRun("google-failed", "google", "2026-12-03T10:00:00.000Z", "failed");
    insertRun("google-partial", "google", "2026-12-03T11:00:00.000Z", "partial");
    insertRun("google-dry-run", "google", "2026-12-03T12:00:00.000Z", "success", 1);
    insertRun("openrouter-success", "openrouter", "2026-12-03T09:00:00.000Z", "success");

    const runs = getLatestSuccessfulCollectorRuns();
    expect(runs).toEqual([
      { providerName: "Google AI (Gemini)", finishedAt: "2026-12-02T10:00:00.000Z" },
      { providerName: "OpenRouter", finishedAt: "2026-12-03T09:00:00.000Z" },
    ]);
    expect(JSON.stringify(runs)).not.toContain("private");
    expect(Object.keys(runs[0]).sort()).toEqual(["finishedAt", "providerName"]);
  });

  it("renders a stale warning with only provider and age details", async () => {
    const db = getDb();
    const finishedAt = new Date(Date.now() - COLLECTOR_STALE_AFTER_MS - 60_000).toISOString();
    db.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, error_message, summary)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      "stale-google-run",
      "google",
      finishedAt,
      finishedAt,
      "success",
      "private error detail",
      "private run summary",
    );

    const markup = renderToStaticMarkup(await DataBanner());
    expect(markup).toContain('role="note" data-tone="warn"');
    expect(markup).toContain("Google AI (Gemini)");
    expect(markup).toContain("last collected");
    expect(markup).toContain("h ago");
    expect(markup).not.toContain("private error detail");
    expect(markup).not.toContain("private run summary");
  });
});
