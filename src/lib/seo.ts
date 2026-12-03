import type { MetadataRoute } from "next";
import type { HarnessCompat, Provider } from "./types";
export { getSiteBaseUrl } from "./site-url";
import {
  getAllHarnesses,
  getAllProviders,
  getHarnessCompat,
  getLatestVerifiedOrChangedAt,
  getModelViews,
  STALE_THRESHOLD_DAYS,
  type ModelView,
} from "./queries";

const MAX_VERIFICATION_AGE_MS = STALE_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;
const INDEXABLE_PROVIDER_STATUSES = new Set(["available", "limited", "degraded", "temporarily_free"]);

export type IndexableRoute = {
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
  lastModified?: Date;
};

const STATIC_INDEXABLE_ROUTES: Omit<IndexableRoute, "lastModified">[] = [
  { path: "/dashboard", changeFrequency: "daily", priority: 1 },
  { path: "/free", changeFrequency: "daily", priority: 0.9 },
  { path: "/models", changeFrequency: "daily", priority: 0.9 },
  { path: "/providers", changeFrequency: "weekly", priority: 0.8 },
  { path: "/harnesses", changeFrequency: "weekly", priority: 0.7 },
  { path: "/best", changeFrequency: "daily", priority: 0.8 },
  { path: "/changes", changeFrequency: "daily", priority: 0.6 },
  { path: "/api-docs", changeFrequency: "monthly", priority: 0.4 },
];

function asDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp) : undefined;
}

function latestDate(...values: (string | null | undefined)[]): Date | undefined {
  const dates = values.map(asDate).filter((value): value is Date => value !== undefined);
  if (!dates.length) return undefined;
  return new Date(Math.max(...dates.map((date) => date.getTime())));
}

/** Seed, collector-only, unverified, stale, or future-dated claims are not indexable. */
export function hasRecentProductionVerification(
  record: {
    dataOrigin?: string;
    verificationConfidence: string;
    lastVerifiedAt: string | null;
  },
  now = Date.now(),
): boolean {
  if (
    record.dataOrigin !== "production" ||
    record.verificationConfidence !== "verified" ||
    !record.lastVerifiedAt
  ) {
    return false;
  }
  const verifiedAt = Date.parse(record.lastVerifiedAt);
  return Number.isFinite(verifiedAt) &&
    verifiedAt <= now &&
    now - verifiedAt <= MAX_VERIFICATION_AGE_MS;
}

export function isIndexableModelView(model: ModelView): boolean {
  return model.routes.some((route) =>
    route.freshness === "live_verified" &&
    hasRecentProductionVerification(route.availability),
  );
}

export function isIndexableProvider(provider: Provider): boolean {
  return INDEXABLE_PROVIDER_STATUSES.has(provider.status) &&
    hasRecentProductionVerification(provider);
}

export function isIndexableHarness(harnessId: string): boolean {
  return getHarnessCompat({ harnessId }).some((compat: HarnessCompat) =>
    compat.freeStatus === "free" &&
    hasRecentProductionVerification(compat),
  );
}

export function getIndexableRoutes(): IndexableRoute[] {
  const siteLastModified = asDate(getLatestVerifiedOrChangedAt() ?? undefined);
  const routes: IndexableRoute[] = STATIC_INDEXABLE_ROUTES.map((route) => ({
    ...route,
    lastModified: siteLastModified,
  }));

  for (const model of getModelViews()) {
    if (!isIndexableModelView(model)) continue;
    const lastVerifiedAt = model.routes
      .filter((route) => route.freshness === "live_verified")
      .map((route) => route.availability.lastVerifiedAt);
    routes.push({
      path: `/models/${encodeURIComponent(model.id)}`,
      changeFrequency: "weekly",
      priority: 0.7,
      lastModified: latestDate(
        getLatestVerifiedOrChangedAt({ type: "model", id: model.id }),
        ...lastVerifiedAt,
      ),
    });
  }

  for (const provider of getAllProviders()) {
    if (!isIndexableProvider(provider)) continue;
    routes.push({
      path: `/providers/${encodeURIComponent(provider.id)}`,
      changeFrequency: "weekly",
      priority: 0.6,
      lastModified: latestDate(
        getLatestVerifiedOrChangedAt({ type: "provider", id: provider.id }),
        provider.lastVerifiedAt,
      ),
    });
  }

  const compatibilityByHarness = new Map<string, HarnessCompat[]>();
  for (const compat of getHarnessCompat()) {
    const rows = compatibilityByHarness.get(compat.harnessId) ?? [];
    rows.push(compat);
    compatibilityByHarness.set(compat.harnessId, rows);
  }

  for (const harness of getAllHarnesses()) {
    const verifiedCompat = (compatibilityByHarness.get(harness.id) ?? []).filter((compat) =>
      compat.freeStatus === "free" && hasRecentProductionVerification(compat),
    );
    if (verifiedCompat.length === 0) continue;
    routes.push({
      path: `/harnesses/${encodeURIComponent(harness.id)}`,
      changeFrequency: "weekly",
      priority: 0.5,
      lastModified: latestDate(
        getLatestVerifiedOrChangedAt({ type: "harness", id: harness.id }),
        ...verifiedCompat.map((compat) => compat.lastVerifiedAt),
      ),
    });
  }

  return routes;
}
