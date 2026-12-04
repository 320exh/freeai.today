import { beforeEach, describe, expect, it } from "vitest";
import { getDb, resetDb } from "@/lib/db";
import { deactivateActiveSeedRoutes, getActiveSeedRouteCandidates } from "@/lib/catalog-maintenance";

const db = getDb();

function insertRoute(
  id: string,
  dataOrigin: string,
  collectionMode: "seed" | "frozen" | "live",
  isActive = 1,
): void {
  db.prepare(`
    INSERT INTO availability (
      id, model_id, provider_id, access_type, status, is_active, source_url,
      last_verified_at, verification_method, verification_confidence,
      verification_notes, data_origin, collection_mode
    ) VALUES (?, ?, 'provider-a', 'free_tier', 'available', ?, 'https://example.com/source',
              '2026-08-15', 'manual', 'verified', 'original note', ?, ?)
  `).run(id, id, isActive, dataOrigin, collectionMode);
}

describe("seed/frozen route cleanup", () => {
  beforeEach(() => {
    resetDb();
    db.exec("DELETE FROM availability; DELETE FROM change_history;");
    insertRoute("seed-route", "seed", "seed");
    insertRoute("frozen-route", "seed", "frozen");
    insertRoute("production-route", "production", "frozen");
    insertRoute("live-route", "seed", "live");
    insertRoute("inactive-route", "seed", "seed", 0);
    db.prepare(`
      INSERT INTO change_history
        (id, entity_type, entity_id, field_changed, old_value, new_value, change_source, detected_at)
      VALUES ('prior-history', 'availability', 'seed-route', 'added', NULL, 'free_tier', 'test', '2026-08-15')
    `).run();
  });

  it("unlists only active seed-origin seed/frozen routes and appends a non-transition audit row", () => {
    expect(getActiveSeedRouteCandidates(db).map((route) => route.id)).toEqual(["frozen-route", "seed-route"]);

    const affected = deactivateActiveSeedRoutes(db, new Date("2026-12-03T12:00:00.000Z"));
    expect(new Set(affected)).toEqual(new Set(["seed-route", "frozen-route"]));

    const rows = db.prepare("SELECT * FROM availability ORDER BY id").all();
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    expect(byId.get("seed-route")).toMatchObject({
      is_active: 0,
      status: "available",
      data_origin: "seed",
      collection_mode: "seed",
      verification_confidence: "verified",
      last_verified_at: "2026-08-15",
    });
    expect(byId.get("seed-route")?.verification_notes).toContain("original note");
    expect(byId.get("production-route")?.is_active).toBe(1);
    expect(byId.get("live-route")?.is_active).toBe(1);
    expect(byId.get("inactive-route")?.is_active).toBe(0);

    const history = db.prepare("SELECT * FROM change_history ORDER BY id").all();
    expect(history.some((row) => row.id === "prior-history")).toBe(true);
    expect(history.filter((row) => row.field_changed === "listing_deactivated")).toHaveLength(2);
    expect(history.some((row) => row.field_changed === "removed")).toBe(false);
    expect(deactivateActiveSeedRoutes(db, new Date("2026-12-04T12:00:00.000Z"))).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM change_history WHERE field_changed = 'listing_deactivated'").get()?.count).toBe(2);
  });
});
