import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getChangesRoute } from "@/app/api/changes/route";
import { getDb, resetDb } from "@/lib/db";
import { seedDatabase } from "@/lib/seed";
import { getChangePage } from "@/lib/queries";
import { categorizeChange } from "@/lib/intelligence";

const db = getDb();
const FIXTURES = [
  { id: "archive-01", entityId: "model-alpha__provider-a", field: "added", oldValue: null, newValue: "free" },
  { id: "archive-02", entityId: "model-alpha__provider-a", field: "removed", oldValue: "free", newValue: null },
  { id: "archive-03", entityId: "model-alpha__provider-a", field: "quota_change", oldValue: "500", newValue: "reduced to 100" },
  { id: "archive-04", entityId: "model-alpha__provider-b", field: "status_change", oldValue: "paid", newValue: "free tier" },
  { id: "archive-05", entityId: "model-beta__provider-a", field: "removed", oldValue: "free", newValue: null },
  { id: "archive-06", entityId: "model-beta__provider-a", field: "source_note", oldValue: null, newValue: "source refreshed" },
  { id: "archive-07", entityId: "model-gamma__provider-c", field: "status_change", oldValue: "paid", newValue: "unavailable" },
  { id: "archive-08", entityId: "model-gamma__provider-c", field: "status_change", oldValue: "unavailable", newValue: "available" },
  { id: "archive-09", entityId: "model-gamma__provider-c", field: "status_change", oldValue: "free tier", newValue: "paid" },
  { id: "archive-10", entityId: "model-gamma__provider-c", field: "rate_limit_change", oldValue: "verified/available", newValue: "verified/available" },
  { id: "archive-11", entityId: "model-gamma__provider-c", field: "pricing_change", oldValue: "free", newValue: "$1 paid" },
  { id: "archive-12", entityId: "model-gamma__provider-c", field: "pricing_change", oldValue: "paid", newValue: "free" },
  { id: "archive-13", entityId: "model-gamma__provider-c", field: "provider_change", oldValue: "provider-c", newValue: "provider-d" },
  { id: "archive-14", entityId: "model-gamma__provider-c", field: "quota_change", oldValue: "100 requests", newValue: "up to 200 requests" },
] as const;

function insertFixtureChanges(): void {
  const insert = db.prepare(`
    INSERT INTO change_history (
      id, entity_type, entity_id, field_changed, old_value, new_value,
      change_source, detected_at, verified_at, notes
    ) VALUES (?, 'model', ?, ?, ?, ?, 'test', '2030-01-01T12:00:00.000Z', NULL, NULL)
  `);
  for (const change of FIXTURES) {
    insert.run(change.id, change.entityId, change.field, change.oldValue, change.newValue);
  }
}

describe("change history pagination", () => {
  beforeEach(() => {
    resetDb();
    seedDatabase();
    db.exec("DELETE FROM change_history");
    insertFixtureChanges();
  });

  afterEach(() => {
    resetDb();
    seedDatabase();
  });

  it("uses a deterministic tie-breaker so adjacent pages have no duplicate or missing rows", () => {
    const pageSize = 2;
    const first = getChangePage({}, { limit: pageSize, offset: 0 });
    const ids = [...first.changes];
    for (let offset = pageSize; offset < first.total; offset += pageSize) {
      ids.push(...getChangePage({}, { limit: pageSize, offset }).changes);
    }
    const orderedIds = ids.map((change) => change.id);

    expect(first.total).toBe(FIXTURES.length);
    expect(orderedIds).toEqual(FIXTURES.map((change) => change.id).reverse());
    expect(new Set(orderedIds).size).toBe(FIXTURES.length);
    expect(getChangePage({}, { limit: pageSize, offset: pageSize }).changes.map((change) => change.id))
      .toEqual(ids.slice(pageSize, pageSize * 2).map((change) => change.id));
  });

  it("applies category, provider, and model filters before paging and counts", () => {
    const filtered = getChangePage(
      { category: "removed", provider: "provider-a", model: "model-alpha" },
      { limit: 10, offset: 0 },
    );

    expect(filtered.total).toBe(1);
    expect(filtered.changes.map((change) => change.id)).toEqual(["archive-02"]);
    expect(filtered.categoryCounts).toMatchObject({
      became_free: 1,
      removed: 1,
      limit_decreased: 1,
    });
  });

  it("resolves nested OpenRouter model IDs in availability change filters and API output", async () => {
    const modelId = "openrouter__deepseek/deepseek-r1:free";
    const availabilityId = `${modelId}__openrouter`;
    db.prepare("INSERT INTO models (id, name, provider_id) VALUES (?, ?, ?)")
      .run(modelId, "DeepSeek R1 via OpenRouter", "deepseek");
    db.prepare(`
      INSERT INTO availability (id, model_id, provider_id, access_type, status, is_active)
      VALUES (?, ?, 'openrouter', 'free_through_aggregator', 'unavailable', 0)
    `).run(availabilityId, modelId);
    db.prepare(`
      INSERT INTO change_history (
        id, entity_type, entity_id, field_changed, old_value, new_value,
        change_source, detected_at, verified_at, notes
      ) VALUES (
        'openrouter-nested-id', 'availability', ?, 'removed', 'likely/available', 'unavailable',
        'test', '2030-01-02T12:00:00.000Z', NULL, NULL
      )
    `).run(availabilityId);

    const filtered = getChangePage(
      { category: "removed", provider: "openrouter", model: modelId },
      { limit: 10, offset: 0 },
    );
    expect(filtered.total).toBe(1);

    const response = await getChangesRoute(new Request(
      `https://freeai.today/api/changes?category=removed&provider=openrouter&model=${encodeURIComponent(modelId)}`,
    ));
    const body = await response.json() as {
      changes: { entityName: string; modelId: string; providerId: string }[];
    };

    expect(response.status).toBe(200);
    expect(body.changes).toContainEqual(expect.objectContaining({
      entityName: "DeepSeek R1 via OpenRouter",
      modelId,
      providerId: "openrouter",
    }));
  });

  it("keeps filtered page boundaries stable without duplicate or missing rows", () => {
    const filters = { category: "removed", provider: "provider-a" };
    const first = getChangePage(filters, { limit: 1, offset: 0 });
    const second = getChangePage(filters, { limit: 1, offset: 1 });
    const ids = [...first.changes, ...second.changes].map((change) => change.id);

    expect(first.total).toBe(2);
    expect(second.total).toBe(2);
    expect(ids).toEqual(["archive-05", "archive-02"]);
    expect(new Set(ids).size).toBe(2);
  });

  it("keeps SQL category filtering and counts aligned with the canonical classifier", () => {
    const page = getChangePage({}, { limit: FIXTURES.length, offset: 0 });
    const expectedCounts = page.changes.reduce<Record<string, number>>((counts, change) => {
      const category = categorizeChange(change);
      if (category) counts[category] = (counts[category] ?? 0) + 1;
      return counts;
    }, {});

    expect(page.categoryCounts).toEqual(expectedCounts);
    for (const category of Object.keys(expectedCounts)) {
      const filtered = getChangePage({ category }, { limit: FIXTURES.length, offset: 0 });
      expect(filtered.changes.every((change) => categorizeChange(change) === category)).toBe(true);
      expect(filtered.total).toBe(expectedCounts[category]);
    }
  });

  it("supports API offset pagination after SQL filters", async () => {
    const response = await getChangesRoute(new Request(
      "https://freeai.today/api/changes?category=removed&provider=provider-a&limit=1&offset=1",
    ));
    const body = await response.json() as {
      count: number;
      limit: number;
      offset: number;
      total: number;
      changes: { id: string }[];
    };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ count: 1, limit: 1, offset: 1, total: 2 });
    expect(body.changes.map((change) => change.id)).toEqual(["archive-02"]);
  });
});
