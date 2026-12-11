import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/collectors/openrouter";
import { GEMINI_CLAIM_TTL_MS, GEMINI_EVIDENCE_MODEL_IDS } from "@/lib/collectors/gemini-evidence";
import { runGeminiCollector } from "@/lib/collectors/run";
import { getDb, resetDb } from "@/lib/db";
import {
  getAvailability,
  getDashboardStats,
  getFreeModels,
  getLatestCollectorFreshnessRuns,
  getModelView,
  getModelViews,
  getQuickSearchIndex,
  queryModels,
} from "@/lib/queries";
import { getCollectorHealthStatuses } from "@/lib/collector-health";
import { buildFreeAccessRoutes, recommendFreeAccess } from "@/lib/intelligence";
import { GET as getFreeModelsApi } from "@/app/api/models/free/route";
import { DataBanner } from "@/components/DataBanner";
import ModelsPage from "@/app/(app)/models/page";
import ModelPage, { generateMetadata as generateModelMetadata } from "@/app/(app)/models/[...id]/page";

const navigationMock = vi.hoisted(() => ({ push: vi.fn(), search: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigationMock.push }),
  usePathname: () => "/models",
  useSearchParams: () => new URLSearchParams(navigationMock.search),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

function pricingSection(modelId: string): string {
  return pricingSectionWithValues(modelId, "Free of charge", "Free of charge");
}

function pricingSectionWithValues(modelId: string, input: string, output: string): string {
  const heading = modelId === "gemini-3.8-flash"
    ? '## Gemini 3.8 Flash  {% id="gemini-3.8-flash" %}'
    : `## Pricing for \`${modelId}\``;
  return `${heading}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price
  * ${input}
  * $0.75
  ---
  * Output price (including thinking tokens)
  * ${output}
  * $3.75
  {% /table %}
  {% /tab %}
{% /tabs %}
`;
}

const modelsMarkdown = `# Gemini API models
${GEMINI_EVIDENCE_MODEL_IDS.map((id) =>
  id === "gemini-2.5-flash-lite"
    ? `- \`${id}\`: This model is not deprecated; access is currently limited to users who have actively used Gemini 2.5 models in the past.`
    : `- \`${id}\`: Available through the Gemini API.`,
).join("\n")}
`;

const PRICING_MARKDOWN = `# Gemini API pricing
${[
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
].map((id) => pricingSection(id)).join("\n")}
`;

const deprecationsMarkdown = `# Gemini API deprecations
- Requests for \`gemini-2.5-flash\` are automatically routed to \`gemini-3.5-flash-lite\` at the same rates.
- Requests for \`gemini-2.5-pro\` are automatically routed to \`gemini-3.8-flash\` at the same rates.
- Requests for \`gemini-3.5-flash\` are automatically routed to \`gemini-3.6-flash\`.
- Requests for \`gemini-3.7-flash\` are automatically routed to \`gemini-3.8-flash\`.
| \`gemini-3.1-flash-lite\` | February 20, 2026 | May 7, 2027 |
`;

const catalog = [
  {
    name: "models/gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    inputTokenLimit: 1_000_000,
    outputTokenLimit: 65_536,
    supportedGenerationMethods: ["generateContent"],
    version: "2.5",
  },
  {
    name: "models/gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    inputTokenLimit: 1_000_000,
    outputTokenLimit: 65_536,
    supportedGenerationMethods: ["generateContent"],
    version: "2.5",
  },
  {
    name: "models/gemini-2.5-flash-lite",
    displayName: "Gemini 2.5 Flash-Lite",
    inputTokenLimit: 1_000_000,
    outputTokenLimit: 8_192,
    supportedGenerationMethods: ["generateContent"],
    version: "2.5",
  },
  {
    name: "models/gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    supportedGenerationMethods: ["generateContent"],
    version: "3.8",
  },
];

const fetchImpl: FetchLike = async (url) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({ models: catalog }),
  text: async () => url.includes("models.md")
    ? modelsMarkdown
    : url.includes("pricing.md")
      ? PRICING_MARKDOWN
      : url.includes("deprecations.md")
        ? deprecationsMarkdown
        : "",
});

function fetchWithPricing(pricingMarkdown: string): FetchLike {
  return async (url, init) => {
    const response = await fetchImpl(url, init);
    return {
      ...response,
      text: async () => url.includes("pricing.md") ? pricingMarkdown : response.text(),
    };
  };
}

const incompleteFetch: FetchLike = async (url, init) => {
  const response = await fetchImpl(url, init);
  return {
    ...response,
    text: async () => url.includes("models.md") ? "" : response.text(),
  };
};

const GEMINI_REQUIRED_CLAIM_COUNT = GEMINI_EVIDENCE_MODEL_IDS.length * 3;

async function renderModelsPage(): Promise<string> {
  return renderToStaticMarkup(await ModelsPage({ searchParams: Promise.resolve({}) }));
}

async function renderModelDetail(modelId: string): Promise<string> {
  return renderToStaticMarkup(await ModelPage({
    params: Promise.resolve({ id: modelId.split("/") }),
  }));
}

async function expectGemini25ProArchivedAndUndiscoverable(detail: string): Promise<void> {
  const availabilityId = "gemini-2.5-pro__google";
  expect(detail).toContain("Archived — deprecated API alias");
  expect(getAvailability({ providerId: "google", activeOnly: true })
    .some((route) => route.id === availabilityId)).toBe(false);
  expect(queryModels({}).some((model) => model.id === "gemini-2.5-pro")).toBe(false);
  expect(getModelViews().some((model) => model.id === "gemini-2.5-pro")).toBe(false);
  expect(getFreeModels().some((model) => model.id === "gemini-2.5-pro")).toBe(false);
  expect(getQuickSearchIndex().some((entry) => entry.id === "gemini-2.5-pro")).toBe(false);

  const listing = await renderModelsPage();
  expect(listing).not.toContain('href="/models/gemini-2.5-pro"');

  const response = await getFreeModelsApi(
    new Request("https://freeai.today/api/models/free?limit=200"),
  );
  expect(response.status).toBe(200);
  const payload = await response.json() as { models: { id: string }[] };
  expect(payload.models.some((model) => model.id === "gemini-2.5-pro")).toBe(false);
}

beforeEach(() => {
  navigationMock.push.mockReset();
  navigationMock.search = "";
  resetDb();
});

describe("Gemini evidence on model pages", () => {
  it("accepts the complete exact-ID claim set in a partial run, including two evaluated unknown prices", async () => {
    const report = await runGeminiCollector({ apiKey: "mock-key", fetchImpl });
    expect(report.status).toBe("partial");

    const googleRefresh = getLatestCollectorFreshnessRuns().find(({ collectorId }) => collectorId === "google");
    expect(googleRefresh).toMatchObject({
      latestRunStatus: "partial",
      refreshComplete: true,
      refreshedClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
    });
    expect(getCollectorHealthStatuses().find(({ id }) => id === "google")).toMatchObject({
      state: "healthy",
      healthy: true,
      refreshComplete: true,
      refreshedClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
    });

    const pricingRows = getDb().prepare(
      `SELECT availability_id, value_json
         FROM availability_claim_evidence
        WHERE claim_key = 'pricing'
          AND availability_id IN (${GEMINI_EVIDENCE_MODEL_IDS.map(() => "?").join(",")})`,
    ).all(...GEMINI_EVIDENCE_MODEL_IDS.map((id) => `${id}__google`)) as {
      availability_id: string;
      value_json: string;
    }[];
    const unknownPricingIds = pricingRows
      .filter(({ value_json }) => JSON.parse(value_json).classification === "unknown")
      .map(({ availability_id }) => availability_id.replace(/__google$/, ""))
      .sort();
    expect(unknownPricingIds).toEqual(["gemini-3.5-flash", "gemini-3.7-flash"]);

    const listing = await renderModelsPage();
    expect(listing).not.toContain('href="/models/gemini-3.5-flash"');
    expect(listing).not.toContain('href="/models/gemini-3.7-flash"');
    const banner = renderToStaticMarkup(await DataBanner());
    expect(banner).toContain("Gemini evidence refreshed");
    expect(banner).not.toContain("refresh incomplete");
  });

  it("lists Gemini 3.8 Flash from current exact-ID Google evidence and published free-tier pricing", async () => {
    const report = await runGeminiCollector({ apiKey: "mock-key", fetchImpl });
    const availabilityId = "gemini-3.8-flash__google";
    expect(report.newFreeRoutes).toContain(availabilityId);

    const db = getDb();
    const pricingRow = db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
    ).get(availabilityId) as { value_json: string };
    expect(JSON.parse(pricingRow.value_json)).toMatchObject({
      exactModelId: "gemini-3.8-flash",
      classification: "free_tier",
      publishedFreeTier: true,
      pricingBasis: "exact_id",
      pricingModelId: "gemini-3.8-flash",
      input: "Free of charge",
      output: "Free of charge",
    });
    const catalogRow = db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
    ).get(availabilityId) as { value_json: string };
    expect(JSON.parse(catalogRow.value_json)).toMatchObject({
      exactModelId: "gemini-3.8-flash",
      listed: true,
      publicDocsMentioned: true,
    });
    expect(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).get(availabilityId)).toMatchObject({
      value_json: expect.stringContaining('"status":"current"'),
    });
    expect(db.prepare(
      `SELECT is_active, status, input_price_per_million, output_price_per_million,
              rate_limit_tpm, rate_limit_rpm, daily_limit, monthly_limit
         FROM availability WHERE id = ?`,
    ).get(availabilityId)).toEqual({
      is_active: 1,
      status: "available",
      input_price_per_million: 0,
      output_price_per_million: 0,
      rate_limit_tpm: null,
      rate_limit_rpm: null,
      daily_limit: null,
      monthly_limit: null,
    });

    const listing = await renderModelsPage();
    expect(listing).toContain('href="/models/gemini-3.8-flash"');
    expect(listing).toContain("Free tier published for this exact model ID");
    expect(queryModels({}).some((model) => model.id === "gemini-3.8-flash")).toBe(true);
    expect(getFreeModels().some((model) => model.id === "gemini-3.8-flash")).toBe(true);
  });

  it.each(["missing", "unknown"] as const)(
    "withholds Gemini 3.8 Flash from discovery when exact-ID pricing is %s",
    async (pricingState) => {
      const exactSection = pricingSection("gemini-3.8-flash");
      const pricingMarkdown = pricingState === "missing"
        ? PRICING_MARKDOWN.replace(exactSection, "")
        : PRICING_MARKDOWN.replace(
            exactSection,
            pricingSectionWithValues("gemini-3.8-flash", "Free of charge", "Not available"),
          );
      const report = await runGeminiCollector({
        apiKey: "mock-key",
        fetchImpl: fetchWithPricing(pricingMarkdown),
      });
      expect(report.status).toBe("partial");

      const availabilityId = "gemini-3.8-flash__google";
      const pricingRow = getDb().prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
      ).get(availabilityId) as { value_json: string };
      expect(JSON.parse(pricingRow.value_json)).toMatchObject({
        exactModelId: "gemini-3.8-flash",
        classification: "unknown",
        publishedFreeTier: false,
      });
      expect(getDb().prepare("SELECT is_active, status FROM availability WHERE id = ?")
        .get(availabilityId)).toEqual({ is_active: 0, status: "unknown" });

      const listing = await renderModelsPage();
      expect(listing).not.toContain('href="/models/gemini-3.8-flash"');
      expect(queryModels({}).some((model) => model.id === "gemini-3.8-flash")).toBe(false);
      expect(getFreeModels().some((model) => model.id === "gemini-3.8-flash")).toBe(false);
    },
  );

  it("keeps freshness stale when an incomplete run retains an expired required claim", async () => {
    const firstRunAt = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await runGeminiCollector({ apiKey: "mock-key", now: firstRunAt, fetchImpl });
    const incompleteRunAt = new Date();
    const report = await runGeminiCollector({
      apiKey: "mock-key",
      now: incompleteRunAt,
      fetchImpl: incompleteFetch,
    });
    expect(report.status).toBe("partial");

    const retainedLifecycle = getDb().prepare(
      `SELECT observed_at
         FROM availability_claim_evidence
        WHERE availability_id = ? AND claim_key = 'lifecycle'`,
    ).get("gemini-2.5-flash-lite__google") as { observed_at: string };
    expect(retainedLifecycle.observed_at).toBe(firstRunAt.toISOString());

    const googleRefresh = getLatestCollectorFreshnessRuns().find(({ collectorId }) => collectorId === "google");
    expect(googleRefresh).toMatchObject({
      latestRunStatus: "partial",
      refreshComplete: false,
      refreshedClaimCount: GEMINI_EVIDENCE_MODEL_IDS.length * 2,
      requiredClaimCount: GEMINI_REQUIRED_CLAIM_COUNT,
    });
    const googleHealth = getCollectorHealthStatuses().find(({ id }) => id === "google");
    expect(googleHealth).toMatchObject({ state: "stale", healthy: false, refreshComplete: false });

    expect(getModelView("gemini-3.8-flash")?.routes.find(
      (route) => route.availability.providerId === "google",
    )?.freshness).toBe("stale");
    const model = getModelView("gemini-2.5-flash-lite");
    expect(model?.routes.find((route) => route.availability.providerId === "google")?.freshness).toBe("stale");
    const banner = renderToStaticMarkup(await DataBanner());
    expect(banner).toContain(
      `latest Gemini partial refresh incomplete (${GEMINI_EVIDENCE_MODEL_IDS.length * 2}/${GEMINI_REQUIRED_CLAIM_COUNT} required claims refreshed,`,
    );
  });

  it("shows claim freshness, lifecycle, sources, observation/expiry, and caveats on /models", async () => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });
    const listing = await renderModelsPage();

    expect(listing).toContain("Gemini 2.5 Flash-Lite");
    expect(listing).toContain("Google evidence");
    expect(listing).toContain("Free tier published for this exact model ID");
    expect(listing).toContain("Access is limited to users with prior Gemini 2.5 model usage.");
    expect(listing).toContain("observed");
    expect(listing).toContain("expires");
    expect(listing).toContain("Google Gemini API — Pricing");
    expect(listing).toContain("earliest possible shutdown: May 7, 2027");
    const detail = await renderModelDetail("gemini-2.5-flash-lite");
    expect(detail).not.toContain("After free");
    expect(detail).not.toContain("Reported token prices");
    expect(getDb().prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get("gemini-3.1-flash-lite__google")).toMatchObject({
        is_active: 1,
        status: "available",
      });
  });

  it("keeps active exact Google aliases out of public discovery before and after a collector refresh", async () => {
    const archivedIds = ["gemini-2.5-flash__google", "gemini-2.5-pro__google"];
    const assertPublicDiscovery = async () => {
      const activeGoogleRoutes = getAvailability({ providerId: "google", activeOnly: true });
      for (const availabilityId of archivedIds) {
        const modelId = availabilityId.replace("__google", "");
        expect(getDb().prepare("SELECT is_active FROM availability WHERE id = ?").get(availabilityId))
          .toEqual({ is_active: 1 });
        expect(activeGoogleRoutes.some((route) => route.id === availabilityId)).toBe(false);
        expect(queryModels({}).some((model) => model.id === modelId)).toBe(false);
        expect(getModelViews().some((model) => model.id === modelId)).toBe(false);
        expect(getFreeModels().some((model) => model.id === modelId)).toBe(false);
        expect(getQuickSearchIndex().some((entry) => entry.id === modelId)).toBe(false);
      }
      expect(activeGoogleRoutes.some((route) => route.id === "gemini-2.5-flash-lite__google")).toBe(true);
      expect(activeGoogleRoutes.some((route) => route.id === "gemini-3.8-flash__google")).toBe(true);
      expect(queryModels({}).some((model) => model.id === "gemini-2.5-flash-lite")).toBe(true);
      expect(queryModels({}).some((model) => model.id === "gemini-3.8-flash")).toBe(true);
      expect(getFreeModels().some((model) => model.id === "gemini-2.5-flash-lite")).toBe(true);
      expect(getFreeModels().some((model) => model.id === "gemini-3.8-flash")).toBe(true);
      expect(getQuickSearchIndex().some((entry) => entry.id === "gemini-2.5-flash-lite")).toBe(true);
      expect(getModelView("gemini-2.5-flash-lite")?.freeRouteCount).toBeGreaterThan(0);
      expect(buildFreeAccessRoutes().some((route) => archivedIds.includes(route.routeId))).toBe(false);
      expect(recommendFreeAccess({ priority: "general", limit: 200 }).some(
        (route) => archivedIds.includes(route.routeId),
      )).toBe(false);

      const apiResponse = await getFreeModelsApi(new Request("https://freeai.today/api/models/free?limit=200"));
      expect(apiResponse.status).toBe(200);
      const apiPayload = await apiResponse.json() as { models: { id: string }[]; count: number };
      expect(apiPayload.models.some((model) => archivedIds.some((id) => id.startsWith(`${model.id}__`)))).toBe(false);
      expect(apiPayload.models.some((model) => model.id === "gemini-2.5-flash-lite")).toBe(true);
      expect(apiPayload.count).toBe(getFreeModels().length);
      expect(getDashboardStats().totalFreeModels).toBe(getFreeModels().length);
    };

    const firstRunAt = new Date(Date.now() - 60_000);
    await runGeminiCollector({ apiKey: "mock-key", now: firstRunAt, fetchImpl });
    await assertPublicDiscovery();

    const refreshedAt = new Date();
    await runGeminiCollector({ apiKey: "mock-key", now: refreshedAt, fetchImpl });
    for (const availabilityId of archivedIds) {
      expect(getDb().prepare(
        "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
      ).get(availabilityId)).toEqual({ observed_at: refreshedAt.toISOString() });
    }
    await assertPublicDiscovery();
  });

  it("links the archived Pro page to its current Google free route and preserves the source notice", async () => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });

    expect(getModelView("gemini-3.8-flash")?.routes.some(
      (route) =>
        route.availability.id === "gemini-3.8-flash__google" &&
        route.provider.id === "google",
    )).toBe(true);

    for (const availabilityId of ["gemini-2.5-flash__google", "gemini-2.5-pro__google"]) {
      expect(getDb().prepare("SELECT is_active FROM availability WHERE id = ?").get(availabilityId))
        .toEqual({ is_active: 1 });
    }

    const flashDetail = await renderModelDetail("gemini-2.5-flash");
    const flashMetadata = await generateModelMetadata({
      params: Promise.resolve({ id: ["gemini-2.5-flash"] }),
    });
    expect(flashDetail).toContain("Archived — deprecated API alias");
    expect(flashDetail).toContain("automatically routes Gemini 2.5 Flash API requests");
    expect(flashDetail).toContain("at the same rates");
    expect(flashDetail).toContain('href="/models/gemini-3.5-flash-lite"');
    expect(flashDetail).toContain("gemini-3.5-flash-lite");
    expect(flashDetail).toContain("deprecated_alias");
    expect(flashDetail).toContain("Google Gemini API — Deprecations");
    expect(flashMetadata.title).toBe("Free access to Gemini 2.5 Flash");

    const proDetail = await renderModelDetail("gemini-2.5-pro");
    const proMetadata = await generateModelMetadata({
      params: Promise.resolve({ id: ["gemini-2.5-pro"] }),
    });
    expect(proDetail).toContain("automatically routes Gemini 2.5 Pro API requests");
    expect(proDetail).toContain("gemini-3.8-flash");
    expect(proDetail).toContain('href="/models/gemini-3.8-flash"');
    expect(proDetail).toContain('href="https://aistudio.google.com/docs/deprecations"');
    expect(proDetail).toContain("Google Gemini API — Deprecations");
    expect(proMetadata.title).toBe("Free access to Gemini 2.5 Pro");
    await expectGemini25ProArchivedAndUndiscoverable(proDetail);
  });

  it("falls back to Google's deprecation guidance when the exact Pro replacement route is not current-free", async () => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });
    getDb().prepare(
      "UPDATE availability SET is_active = 0, status = 'unknown' WHERE id = ?",
    ).run("gemini-3.8-flash__google");
    expect(getModelView("gemini-3.8-flash")?.routes.some(
      (route) => route.availability.id === "gemini-3.8-flash__google",
    )).toBe(false);

    const proDetail = await renderModelDetail("gemini-2.5-pro");
    expect(proDetail).toContain("Archived — deprecated API alias");
    expect(proDetail).toContain("automatically routes Gemini 2.5 Pro API requests");
    expect(proDetail).not.toContain('href="/models/gemini-3.8-flash"');
    expect(proDetail).toContain('href="https://aistudio.google.com/docs/deprecations"');
    expect(proDetail).toContain("Google&#x27;s official replacement guidance");
    expect(proDetail).toContain("Google Gemini API — Deprecations");
    await expectGemini25ProArchivedAndUndiscoverable(proDetail);
  });

  it("keeps the archive label when the preserved exact-ID lifecycle observation expires or changes", async () => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });

    const availabilityId = "gemini-2.5-flash__google";
    const observedAt = new Date(Date.now() - GEMINI_CLAIM_TTL_MS - 1).toISOString();
    getDb().prepare(
      "UPDATE availability_claim_evidence SET observed_at = ? WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).run(observedAt, availabilityId);
    const lifecycle = getDb().prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).get(availabilityId) as { value_json: string };
    const value = JSON.parse(lifecycle.value_json) as Record<string, unknown>;
    getDb().prepare(
      "UPDATE availability_claim_evidence SET value_json = ? WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).run(JSON.stringify({ ...value, exactModelId: "gemini-2.5-pro" }), availabilityId);

    const detail = await renderModelDetail("gemini-2.5-flash");
    const archivedRoute = getModelView("gemini-2.5-flash")?.archivedRoutes.find(
      (route) => route.availability.id === availabilityId,
    );
    expect(archivedRoute?.claimEvidence.find((claim) => claim.claimKey === "lifecycle")?.freshness)
      .toBe("stale");
    expect(detail).toContain("Archived — deprecated API alias");
    expect(detail).toContain("lifecycle · stale");
    expect(detail).toContain('href="/models/gemini-3.5-flash-lite"');
  });

  it.each([
    ["gemini-3.5-flash", "gemini-3.6-flash"],
    ["gemini-3.7-flash", "gemini-3.8-flash"],
  ])("keeps %s out of confirmed-free /models results and shows unknown evidence on detail", async (modelId, replacementId) => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });

    const listMarkup = await renderModelsPage();
    expect(listMarkup).not.toContain(`href="/models/${modelId}"`);
    const listModels = queryModels({ sort: "live-first" });
    expect(listModels.some((model) => model.id === modelId)).toBe(false);

    const model = getModelView(modelId);
    expect(model?.freeRouteCount).toBe(0);
    const withheld = model?.withheldRoutes.find((route) => route.availability.providerId === "google");
    expect(withheld?.availability).toMatchObject({ isActive: false, status: "unknown" });
    expect(withheld?.claimEvidence.find((claim) => claim.claimKey === "pricing")).toMatchObject({
      freshness: "current",
      value: {
        classification: "unknown",
        publishedFreeTier: false,
      },
    });

    const detail = await renderModelDetail(modelId);
    expect(detail).toContain("Free access not confirmed");
    expect(detail).toContain("Published pricing unknown");
    expect(detail).toContain(`Deprecated API alias → ${replacementId}`);
    expect(detail).toContain("Google Gemini API — Deprecations");
    expect(detail).toContain("Observed");
    expect(detail).toContain("Expires");
    expect(detail).toContain("Published pricing is not project eligibility");
    expect(detail).not.toContain("Free tier published for this exact model ID");
    expect(detail).not.toContain("Published pricing is not free of charge");
    expect(detail).not.toContain("Shut down; no longer served");
  });

  it("does not render a per-model TPM limit as a free quota or allowance after refresh", async () => {
    const refreshedFetch: FetchLike = async (url, init) => {
      const response = await fetchImpl(url, init);
      return {
        ...response,
        json: async () => ({
          models: [
            ...catalog,
            {
              name: "models/gemini-2.0-flash",
              displayName: "Gemini 2.0 Flash",
              inputTokenLimit: 1_000_000,
              outputTokenLimit: 8_192,
              supportedGenerationMethods: ["generateContent"],
              version: "2.0",
            },
          ],
        }),
      };
    };
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl: refreshedFetch });

    const listing = await renderModelsPage();
    expect(listing).toContain('href="/models/gemini-2.0-flash"');
    expect(listing).not.toContain("10,000,000 TPM");

    const detail = await renderModelDetail("gemini-2.0-flash");
    expect(detail).toContain("Free quota");
    expect(detail).toContain("Not specified");
    expect(detail).toContain("Rate limit");
    expect(detail).toContain("10,000,000/min tok");
    expect(detail).toContain("Project-specific free quota is unknown");
    expect(detail).not.toContain("Free allowance: 10,000,000 TPM");
  });

  it("marks a Gemini route stale if any required exact-ID observation is missing", async () => {
    await runGeminiCollector({ apiKey: "mock-key", fetchImpl });
    getDb().prepare(
      "DELETE FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).run("gemini-2.5-flash-lite__google");

    const model = getModelView("gemini-2.5-flash-lite");
    const route = model?.routes.find((item) => item.availability.providerId === "google");
    expect(route?.freshness).toBe("stale");

    const listing = await renderModelsPage();
    expect(listing).toContain("Stale");
  });
});
