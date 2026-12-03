import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api-error";
import { withRequestLogging } from "@/lib/server-logger";
import { queryModels, getAllProviders, getAllHarnesses, type ModelFilters, type ModelView } from "@/lib/queries";
import { serializeModelView } from "@/lib/api";
import type { AccessType, VerificationConfidence, FreshnessTier, DataOrigin, CollectionMode } from "@/lib/types";
import { parseExpiringDays } from "@/lib/expiring";
import { withPublicApiCache } from "@/lib/public-api-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KNOWN_ACCESS: AccessType[] = [
  "completely_free", "free_tier", "free_credits", "free_with_limits",
  "free_through_aggregator", "free_through_harness", "free_local", "temporarily_free", "community_unofficial", "direct_api",
];
const KNOWN_ORIGIN: DataOrigin[] = ["seed", "production", "user_report", "live_collector"];
const KNOWN_CONF: VerificationConfidence[] = ["verified", "likely", "unverified", "stale"];
const KNOWN_COLLECTION_MODE: CollectionMode[] = ["live", "frozen", "seed"];

// Convenience aliases (req 17) so callers can use short/intuitive tokens.
const ACCESS_ALIASES: Record<string, AccessType> = {
  aggregator: "free_through_aggregator",
  agg: "free_through_aggregator",
  openrouter: "free_through_aggregator",
  harness: "free_through_harness",
  local: "free_local",
  self_hosted: "free_local",
  direct: "direct_api",
  direct_api: "direct_api",
  credits: "free_credits",
  community: "community_unofficial",
  promo: "temporarily_free",
};

function expandAccessAliases(raw: string | null): AccessType[] | undefined {
  if (!raw) return undefined;
  const out = new Set<AccessType>();
  for (const token of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const lower = token.toLowerCase();
    if ((KNOWN_ACCESS as string[]).includes(lower)) out.add(lower as AccessType);
    else if (ACCESS_ALIASES[lower]) out.add(ACCESS_ALIASES[lower]);
  }
  return out.size ? [...out] : undefined;
}

function csv<T extends string>(v: string | null, allowed: T[]): T[] | undefined {
  if (!v) return undefined;
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean) as T[];
  const filtered = parts.filter((p) => allowed.includes(p));
  return filtered.length ? filtered : undefined;
}

function toNum(v: string | null): number | undefined {
  if (v == null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function boolParam(v: string | null): boolean | undefined {
  if (v == null) return undefined;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return undefined;
}

export const GET = withRequestLogging("/api/models/free", (req: Request) => {
  try {
    const url = new URL(req.url);
    const p = url.searchParams;

    const limit = Math.min(Math.max(toNum(p.get("limit")) ?? 50, 1), 200);
    const offset = Math.max(toNum(p.get("offset")) ?? 0, 0);

    const filters: ModelFilters = {
      q: p.get("q")?.trim() || undefined,
      access: expandAccessAliases(p.get("access")),
      verified: csv<VerificationConfidence>(p.get("verified"), KNOWN_CONF),
      origin: csv<DataOrigin>(p.get("origin"), KNOWN_ORIGIN),
      collection_mode: csv<CollectionMode>(p.get("collection_mode"), KNOWN_COLLECTION_MODE),
      coding: boolParam(p.get("coding")) ?? false,
      reasoning: boolParam(p.get("reasoning")) ?? false,
      vision: boolParam(p.get("vision")) ?? false,
      toolCalling: boolParam(p.get("toolCalling")) ?? false,
      structuredOutput: boolParam(p.get("structuredOutput")) ?? false,
      longContext: boolParam(p.get("longContext")) ?? false,
      openSource: boolParam(p.get("openSource")) ?? false,
      provider: p.get("provider")?.split(",").map((s) => s.trim()).filter(Boolean) || undefined,
      harness: p.get("harness")?.trim() || undefined,
      noPayment: boolParam(p.get("noPayment")) ?? boolParam(p.get("noCard")) ?? false,
      noSignup: boolParam(p.get("noSignup")) ?? false,
      apiKeyRequired: p.get("apiKeyRequired") ? (boolParam(p.get("apiKeyRequired")) ?? null) : null,
      minContext: toNum(p.get("minContext")),
      expiring: parseExpiringDays(p.get("expiring")),
      sort: (p.get("sort") as ModelFilters["sort"]) || "live-first",
    };

    const all = queryModels(filters);
    const page = all.slice(offset, offset + limit);

    const freshnessBuckets: Record<FreshnessTier, number> = {
      live_verified: 0, likely: 0, unverified: 0, seed_demo: 0, stale: 0, expired: 0, unavailable: 0,
    };
    for (const m of all) freshnessBuckets[m.bestFreshness]++;

    const activeFilters = Object.fromEntries(
      Object.entries(filters).filter(([, v]) => v !== undefined && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0))
    );

    return withPublicApiCache(req, NextResponse.json({
      count: all.length,
      limit,
      offset,
      filters: activeFilters,
      freshness: freshnessBuckets,
      note: "Routes are classified by collection_mode: 'live' (live collector), 'frozen' (collector fallback), or 'seed' (curated demo data). Routes with collection_mode 'seed' or 'frozen' are NOT live-verified. Check the `freshness` and `collection_mode` fields per route.",
      models: page.map(serializeModelView),
    }));
  } catch (err) {
    return apiErrorResponse(req, err, "Failed to query models");
  }
});
