import { describe, it, expect } from "vitest";
import { getAllModels, getModelView, getFreeModels } from "@/lib/queries";
import { serializeModelView, serializeSource, serializeScoredModel } from "@/lib/api";
import { getDb } from "@/lib/db";
import type { ScoredModel } from "@/lib/queries";

describe("API serialization", () => {
  it("exposes freshness and per-route sources on a model view", () => {
    const model = getAllModels()[0];
    const view = getModelView(model.id)!;
    const out = serializeModelView(view);

    expect(out).toHaveProperty("bestFreshness");
    expect(out).toHaveProperty("dataQuality");
    expect(Array.isArray(out.routes)).toBe(true);
    for (const r of out.routes) {
      expect(r).toHaveProperty("freshness");
      expect(Array.isArray(r.sources)).toBe(true);
    }
  });

  it("serializeSource includes reliability fields", () => {
    const free = getFreeModels();
    const view = getModelView(free[0].id)!;
    const src = view.routes[0].sources[0];
    if (src) {
      const s = serializeSource(src);
      expect(s).toHaveProperty("reliability");
      expect(s).toHaveProperty("lastCheckedAt");
    }
  });

  it("returns linked source evidence on its availability route", () => {
    const db = getDb();
    const model = getFreeModels()[0];
    const initialView = getModelView(model.id)!;
    const route = initialView.routes[0];
    const sourceId = "api-source-link-regression";

    db.prepare(
      `INSERT INTO sources (id, url, title, source_type, provider_id, is_verified, reliability)
       VALUES (?, ?, ?, ?, ?, 1, 'verified')`,
    ).run(sourceId, "https://source-link-regression.example/evidence", "Regression evidence", "official_docs", route.provider.id);
    db.prepare(
      "INSERT INTO availability_sources (availability_id, source_id, role) VALUES (?, ?, 'evidence')",
    ).run(route.availability.id, sourceId);

    try {
      const view = getModelView(model.id)!;
      const linkedRoute = view.routes.find(({ availability }) => availability.id === route.availability.id)!;
      const serializedRoute = serializeModelView(view).routes.find(({ availabilityId }) => availabilityId === route.availability.id)!;

      expect(linkedRoute.sources.map(({ id }) => id)).toContain(sourceId);
      expect(serializedRoute.sources.map(({ id }) => id)).toContain(sourceId);
    } finally {
      db.prepare("DELETE FROM availability_sources WHERE availability_id = ? AND source_id = ?").run(route.availability.id, sourceId);
      db.prepare("DELETE FROM sources WHERE id = ?").run(sourceId);
    }
  });

  it("serializeScoredModel carries score breakdown", () => {
    const view = getModelView(getAllModels()[0].id)!;
    const scored: ScoredModel = {
      view,
      score: {
        total: 0.8, capability: 0.5, freeAccess: 0.5, reliability: 0.5, freshness: 0.5, availability: 0.5,
      },
    };
    const out = serializeScoredModel(scored);
    expect(out.score.total).toBe(0.8);
    expect(out.score).toHaveProperty("freshness");
  });
});
