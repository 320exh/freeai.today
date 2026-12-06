import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { metadata as rootMetadata } from "@/app/layout";
import { metadata as apiDocsMetadata } from "@/app/(app)/api-docs/page";
import { metadata as bestMetadata } from "@/app/(app)/best/page";
import { metadata as changesMetadata } from "@/app/(app)/changes/page";
import { metadata as dashboardMetadata } from "@/app/(app)/dashboard/page";
import { metadata as freeMetadata } from "@/app/(app)/free/page";
import { metadata as harnessesMetadata } from "@/app/(app)/harnesses/page";
import { metadata as modelsMetadata } from "@/app/(app)/models/page";
import { metadata as providersMetadata } from "@/app/(app)/providers/page";
import { generateMetadata as modelDetailMetadata } from "@/app/(app)/models/[...id]/page";
import { generateMetadata as providerDetailMetadata } from "@/app/(app)/providers/[id]/page";
import { generateMetadata as harnessDetailMetadata } from "@/app/(app)/harnesses/[id]/page";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { getDb } from "@/lib/db";
import {
  getAllProviders,
  getFreeModels,
  getHarnessCompat,
  getLatestVerifiedOrChangedAt,
} from "@/lib/queries";
import { getIndexableRoutes, hasRecentProductionVerification } from "@/lib/seo";

const db = getDb();

type EntityFixture = {
  modelId: string;
  availabilityId: string;
  availability: { data_origin: string; verification_confidence: string; last_verified_at: string | null };
  providerId: string;
  provider: {
    data_origin: string;
    verification_confidence: string;
    last_verified_at: string | null;
    status: string;
  };
  harnessCompatId: string;
  harnessId: string;
  harnessCompat: {
    data_origin: string;
    verification_confidence: string;
    last_verified_at: string | null;
  };
};

function makeVerifiedProductionFixture(): EntityFixture {
  const model = getFreeModels()[0];
  const route = model?.routes[0];
  const harnessCompat = getHarnessCompat().find((item) => item.freeStatus === "free");
  if (!model || !route || !harnessCompat) {
    throw new Error("The seeded database is missing SEO metadata fixtures.");
  }

  const availability = db.prepare(
    "SELECT data_origin, verification_confidence, last_verified_at FROM availability WHERE id = ?",
  ).get(route.availability.id) as EntityFixture["availability"];
  const provider = db.prepare(
    "SELECT data_origin, verification_confidence, last_verified_at, status FROM providers WHERE id = ?",
  ).get(route.provider.id) as EntityFixture["provider"];
  const compat = db.prepare(
    "SELECT data_origin, verification_confidence, last_verified_at FROM model_harness_compatibility WHERE id = ?",
  ).get(harnessCompat.id) as EntityFixture["harnessCompat"];

  const verifiedAt = new Date().toISOString();
  db.prepare(
    "UPDATE availability SET data_origin = 'production', verification_confidence = 'verified', last_verified_at = ? WHERE id = ?",
  ).run(verifiedAt, route.availability.id);
  db.prepare(
    "UPDATE providers SET data_origin = 'production', verification_confidence = 'verified', last_verified_at = ?, status = 'available' WHERE id = ?",
  ).run(verifiedAt, route.provider.id);
  db.prepare(
    "UPDATE model_harness_compatibility SET data_origin = 'production', verification_confidence = 'verified', last_verified_at = ? WHERE id = ?",
  ).run(verifiedAt, harnessCompat.id);

  return {
    modelId: model.id,
    availabilityId: route.availability.id,
    availability,
    providerId: route.provider.id,
    provider,
    harnessCompatId: harnessCompat.id,
    harnessId: harnessCompat.harnessId,
    harnessCompat: compat,
  };
}

function restoreFixture(fixture: EntityFixture | undefined): void {
  if (!fixture) return;
  db.prepare(
    "UPDATE availability SET data_origin = ?, verification_confidence = ?, last_verified_at = ? WHERE id = ?",
  ).run(
    fixture.availability.data_origin,
    fixture.availability.verification_confidence,
    fixture.availability.last_verified_at,
    fixture.availabilityId,
  );
  db.prepare(
    "UPDATE providers SET data_origin = ?, verification_confidence = ?, last_verified_at = ?, status = ? WHERE id = ?",
  ).run(
    fixture.provider.data_origin,
    fixture.provider.verification_confidence,
    fixture.provider.last_verified_at,
    fixture.provider.status,
    fixture.providerId,
  );
  db.prepare(
    "UPDATE model_harness_compatibility SET data_origin = ?, verification_confidence = ?, last_verified_at = ? WHERE id = ?",
  ).run(
    fixture.harnessCompat.data_origin,
    fixture.harnessCompat.verification_confidence,
    fixture.harnessCompat.last_verified_at,
    fixture.harnessCompatId,
  );
}

let fixture: EntityFixture | undefined;
const insertedChangeIds: string[] = [];

afterEach(() => {
  restoreFixture(fixture);
  fixture = undefined;
  const removeChange = db.prepare("DELETE FROM change_history WHERE id = ?");
  for (const id of insertedChangeIds.splice(0)) removeChange.run(id);
});

describe("indexing metadata", () => {
  it("requires a recent, explicitly verified production record for entity indexing", () => {
    const now = Date.parse("2026-12-03T00:00:00.000Z");
    const productionRecord = {
      dataOrigin: "production",
      verificationConfidence: "verified",
      lastVerifiedAt: "2026-11-03T00:00:00.000Z",
    };

    expect(hasRecentProductionVerification(productionRecord, now)).toBe(true);
    expect(hasRecentProductionVerification({
      ...productionRecord,
      lastVerifiedAt: "2026-11-02T23:59:59.999Z",
    }, now)).toBe(false);
    expect(hasRecentProductionVerification({
      ...productionRecord,
      lastVerifiedAt: "2026-12-03T00:00:00.001Z",
    }, now)).toBe(false);
    expect(hasRecentProductionVerification({
      ...productionRecord,
      dataOrigin: "live_collector",
    }, now)).toBe(false);
  });

  it("gives each indexable static page a self-referencing canonical", () => {
    expect(rootMetadata.alternates).toBeUndefined();
    const pages = [
      ["/dashboard", dashboardMetadata],
      ["/free", freeMetadata],
      ["/models", modelsMetadata],
      ["/providers", providersMetadata],
      ["/harnesses", harnessesMetadata],
      ["/best", bestMetadata],
      ["/changes", changesMetadata],
      ["/api-docs", apiDocsMetadata],
    ] as const;

    for (const [path, metadata] of pages) {
      expect(metadata.alternates?.canonical).toBe(path);
    }
  });

  it("derives robots allow rules and sitemap entries from one route list with last-modified dates", () => {
    const routes = getIndexableRoutes();
    const expectedPaths = routes.map((route) => route.path);
    const robotsRules = robots().rules;
    expect(Array.isArray(robotsRules)).toBe(true);
    const rule = (robotsRules as { allow: string[]; disallow: string[] }[])[0];

    expect(rule.allow).toEqual(expectedPaths);
    expect(rule.allow).not.toContain("/");
    expect(rule.disallow).toContain("/");
    expect(sitemap().map((entry) => new URL(entry.url).pathname)).toEqual(expectedPaths);
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) expect(route.lastModified).toBeInstanceOf(Date);
  });

  it("uses the latest verification or related availability change for entity timestamps", () => {
    const model = getFreeModels()[0];
    const route = model?.routes[0];
    const harness = getHarnessCompat()[0];
    if (!model || !route || !harness) {
      throw new Error("The seeded database is missing SEO timestamp fixtures.");
    }

    const addChange = (
      entityType: string,
      entityId: string,
      detectedAt: string,
      verifiedAt: string,
    ) => {
      const id = `seo-test-${randomUUID()}`;
      db.prepare(`
        INSERT INTO change_history (id, entity_type, entity_id, detected_at, verified_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, entityType, entityId, detectedAt, verifiedAt);
      insertedChangeIds.push(id);
    };

    addChange("availability", route.availability.id, "2026-10-15", "2026-10-16");
    addChange("model", model.id, "2026-10-12", "2026-10-12");
    addChange("provider", route.provider.id, "2026-10-13", "2026-10-13");
    addChange("harness", harness.harnessId, "2026-10-14", "2026-10-14");

    expect(getLatestVerifiedOrChangedAt({ type: "model", id: model.id })).toBe("2026-10-16");
    expect(getLatestVerifiedOrChangedAt({ type: "provider", id: route.provider.id })).toBe("2026-10-16");
    expect(getLatestVerifiedOrChangedAt({ type: "harness", id: harness.harnessId })).toBe("2026-10-14");
    expect(getLatestVerifiedOrChangedAt()).toBe("2026-10-16");
  });

  it("excludes seed-only entity pages from indexing, the sitemap, and dynamic metadata", async () => {
    const model = getFreeModels()[0];
    const provider = getAllProviders()[0];
    const harness = getHarnessCompat()[0];
    const paths = getIndexableRoutes().map((route) => route.path);

    expect(paths).not.toContain(`/models/${encodeURIComponent(model.id)}`);
    expect(paths).not.toContain(`/providers/${encodeURIComponent(provider.id)}`);
    expect(paths).not.toContain(`/harnesses/${encodeURIComponent(harness.harnessId)}`);
    expect(sitemap().map((entry) => new URL(entry.url).pathname)).toEqual(paths);
    const modelMetadata = await modelDetailMetadata({ params: Promise.resolve({ id: [model.id] }) });
    expect(modelMetadata.robots).toEqual({ index: false, follow: false });
    expect(modelMetadata.openGraph?.description).toContain("Best-route freshness: Seed / Demo");
    expect(modelMetadata.openGraph?.description).not.toContain("Verified sources");
    expect(modelMetadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect((await providerDetailMetadata({ params: Promise.resolve({ id: provider.id }) })).robots)
      .toEqual({ index: false, follow: false });
    expect((await harnessDetailMetadata({ params: Promise.resolve({ id: harness.harnessId }) })).robots)
      .toEqual({ index: false, follow: false });
  });

  it("adds only recently verified production entities and emits self canonicals for them", async () => {
    fixture = makeVerifiedProductionFixture();

    const modelMetadata = await modelDetailMetadata({
      params: Promise.resolve({ id: [fixture.modelId] }),
    });
    const providerMetadata = await providerDetailMetadata({
      params: Promise.resolve({ id: fixture.providerId }),
    });
    const harnessMetadata = await harnessDetailMetadata({
      params: Promise.resolve({ id: fixture.harnessId }),
    });

    expect(modelMetadata.alternates?.canonical).toBe(`/models/${encodeURIComponent(fixture.modelId)}`);
    expect(providerMetadata.alternates?.canonical).toBe(`/providers/${encodeURIComponent(fixture.providerId)}`);
    expect(harnessMetadata.alternates?.canonical).toBe(`/harnesses/${encodeURIComponent(fixture.harnessId)}`);
    expect(modelMetadata.openGraph).toMatchObject({
      title: expect.stringContaining("Free access to"),
      description: expect.stringContaining("Best-route freshness: Live · Verified"),
      type: "website",
      url: expect.stringContaining(`/models/${encodeURIComponent(fixture.modelId)}`),
    });
    expect(providerMetadata.openGraph?.url).toContain(`/providers/${encodeURIComponent(fixture.providerId)}`);
    expect(harnessMetadata.openGraph?.url).toContain(`/harnesses/${encodeURIComponent(fixture.harnessId)}`);
    expect(providerMetadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(harnessMetadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(modelMetadata.robots).toBeUndefined();
    expect(providerMetadata.robots).toBeUndefined();
    expect(harnessMetadata.robots).toBeUndefined();

    const paths = getIndexableRoutes().map((route) => route.path);
    expect(paths).toContain(`/models/${encodeURIComponent(fixture.modelId)}`);
    expect(paths).toContain(`/providers/${encodeURIComponent(fixture.providerId)}`);
    expect(paths).toContain(`/harnesses/${encodeURIComponent(fixture.harnessId)}`);
    expect(sitemap().map((entry) => new URL(entry.url).pathname)).toEqual(paths);
  });
});
