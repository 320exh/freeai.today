import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getFreeModels } from "@/app/api/models/free/route";
import { getDb, resetDb } from "@/lib/db";
import { seedDatabase } from "@/lib/seed";
import {
  buildFreeAccessRoutes,
  filterFreeAccessRoutes,
  getExpiringFreeRoutes,
  invalidateRouteCache,
} from "@/lib/intelligence";
import { getAllModels, getAllProviders } from "@/lib/queries";
import {
  isExpiringWithinDays,
  parseExpiringDays,
} from "@/lib/expiring";

const db = getDb();
const NOW = new Date("2030-01-01T12:00:00.000Z");
const FIXTURE_PREFIX = "expiring-offer-test-";

interface ExpiringFixture {
  id: string;
  modelId: string;
  expiresAt: string;
}

function insertExpiringFixtures(): ExpiringFixture[] {
  const models = getAllModels();
  const provider = getAllProviders()[0];
  if (models.length < 5 || !provider) {
    throw new Error("The seeded database needs five models and one provider for expiry fixtures.");
  }

  const fixtures = [
    { modelId: models[0].id, expiresAt: "2030-01-01" },
    { modelId: models[1].id, expiresAt: "2030-01-03" },
    { modelId: models[2].id, expiresAt: "2030-01-15" },
    { modelId: models[3].id, expiresAt: "2029-12-31" },
    { modelId: models[4].id, expiresAt: "2030-01-16" },
  ].map((fixture, index) => ({
    id: `${FIXTURE_PREFIX}${index}`,
    ...fixture,
  }));

  const insert = db.prepare(`
    INSERT INTO availability (
      id, model_id, provider_id, access_type, status, is_active,
      verification_confidence, data_origin, collection_mode, expires_at
    ) VALUES (?, ?, ?, 'temporarily_free', 'temporarily_free', 1, 'verified', 'production', 'live', ?)
  `);
  for (const fixture of fixtures) {
    insert.run(fixture.id, fixture.modelId, provider.id, fixture.expiresAt);
  }
  invalidateRouteCache();
  return fixtures;
}

describe("expiring free offers", () => {
  beforeEach(() => {
    resetDb();
    seedDatabase();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    invalidateRouteCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetDb();
    seedDatabase();
    invalidateRouteCache();
  });

  it("validates the expiring-days query parameter", () => {
    expect(parseExpiringDays("14")).toBe(14);
    expect(parseExpiringDays("365")).toBe(365);
    expect(parseExpiringDays(null)).toBeUndefined();
    expect(parseExpiringDays("0")).toBeUndefined();
    expect(parseExpiringDays("366")).toBeUndefined();
    expect(parseExpiringDays("14.5")).toBeUndefined();
    expect(parseExpiringDays("abc")).toBeUndefined();
  });

  it("includes date-only expirations through the end of the day, but rejects expired and out-of-window dates", () => {
    expect(isExpiringWithinDays("2030-01-01", 14, NOW)).toBe(true);
    expect(isExpiringWithinDays("2030-01-15", 14, NOW)).toBe(true);
    expect(isExpiringWithinDays("2030-01-16", 14, NOW)).toBe(false);
    expect(isExpiringWithinDays("2029-12-31", 14, NOW)).toBe(false);
    expect(isExpiringWithinDays("2030-01-01T11:59:59.000Z", 14, NOW)).toBe(false);
    expect(isExpiringWithinDays("not-a-date", 14, NOW)).toBe(false);
  });

  it("returns upcoming dashboard routes in expiry order and excludes expired or distant offers", () => {
    const fixtures = insertExpiringFixtures();
    const filteredRouteIds = filterFreeAccessRoutes(buildFreeAccessRoutes(), { expiring: 14 })
      .map((route) => route.routeId);

    expect(getExpiringFreeRoutes(14).map((route) => route.routeId)).toEqual(
      fixtures.slice(0, 3).map((fixture) => fixture.id),
    );
    expect(new Set(filteredRouteIds)).toEqual(
      new Set(fixtures.slice(0, 3).map((fixture) => fixture.id)),
    );
  });

  it("filters and orders API model results by their earliest active free-route expiry", async () => {
    const fixtures = insertExpiringFixtures();
    const response = await getFreeModels(
      new Request("https://freeai.today/api/models/free?expiring=14&limit=200"),
    );
    const body = await response.json() as {
      count: number;
      filters: Record<string, unknown>;
      models: { id: string }[];
    };

    expect(response.status).toBe(200);
    expect(body.count).toBe(3);
    expect(body.filters.expiring).toBe(14);
    expect(body.models.map((model) => model.id)).toEqual(
      fixtures.slice(0, 3).map((fixture) => fixture.modelId),
    );
  });
});
