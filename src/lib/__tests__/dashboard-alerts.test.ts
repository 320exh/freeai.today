import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DashboardPage from "@/app/(app)/dashboard/page";
import { getDb, resetDb } from "@/lib/db";
import { getDashboardStats, detectContradictions, detectDataQualityIssues } from "@/lib/queries";
import { seedDatabase } from "@/lib/seed";

const db = getDb();

describe("dashboard alerts distinguish activity from unresolved issues", () => {
  beforeEach(() => {
    resetDb();
    seedDatabase();
  });

  it("keeps recent route transitions in the activity arrays without labeling them as alerts", () => {
    const insert = db.prepare(`
      INSERT INTO change_history
        (id, entity_type, entity_id, field_changed, old_value, new_value, change_source, detected_at)
      VALUES (?, 'availability', ?, ?, ?, ?, 'test', ?)
    `);
    const now = new Date().toISOString();
    insert.run("recent-route-added", "model-new__provider-a", "added", null, "free_tier/available", now);
    insert.run("recent-route-removed", "model-old__provider-a", "removed", "free_tier/available", "unavailable", now);
    const laterAuditTime = new Date(Date.now() + 60_000).toISOString();
    for (let index = 0; index < 60; index++) {
      insert.run(`maintenance-${index}`, `seed-route-${index}__provider-a`, "listing_deactivated", null, null, laterAuditTime);
    }

    const stats = getDashboardStats();

    expect(stats.newlyFree.some((change) => change.id === "recent-route-added")).toBe(true);
    expect(stats.recentlyRemoved.some((change) => change.id === "recent-route-removed")).toBe(true);
    expect(stats.alerts.some((alert) => alert.level === "new" || alert.level === "down")).toBe(false);
  });

  it("shows the newest activity in order with its category and before/after values", () => {
    const insert = db.prepare(`
      INSERT INTO change_history
        (id, entity_type, entity_id, field_changed, old_value, new_value, change_source, detected_at)
      VALUES (?, 'availability', ?, ?, ?, ?, 'test', ?)
    `);
    const now = Date.now();
    insert.run(
      "dashboard-older-add",
      "model-added-second__provider-a",
      "added",
      null,
      "free_tier/available",
      new Date(now - 60_000).toISOString(),
    );
    insert.run(
      "dashboard-newer-remove",
      "model-removed-first__provider-a",
      "removed",
      "free_tier/available",
      "unavailable",
      new Date(now - 1_000).toISOString(),
    );

    const markup = renderToStaticMarkup(DashboardPage());
    const recentSectionStart = markup.indexOf("Recent changes");
    const recentSectionEnd = markup.indexOf("</section>", recentSectionStart);
    const recentSection = markup.slice(recentSectionStart, recentSectionEnd);

    expect(recentSection).toContain("Became free");
    expect(recentSection).toContain("Removed");
    expect(recentSection).toContain("No prior free route → free_tier/available");
    expect(recentSection).toContain("free_tier/available → unavailable");
    expect(recentSection.indexOf("model-removed-first")).toBeLessThan(recentSection.indexOf("model-added-second"));
  });

  it("keeps missing quota fields visible as informational findings, not contradictions", () => {
    const findings = detectDataQualityIssues();
    const informational = findings.filter((issue) => issue.severity === "info");

    expect(informational.some((issue) => issue.code === "missing_quota")).toBe(true);
    expect(detectContradictions()).toEqual(findings.filter((issue) => issue.severity !== "info"));
    expect(detectContradictions().some((issue) => issue.code === "missing_quota")).toBe(false);
  });
});
