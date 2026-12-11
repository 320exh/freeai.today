import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resetDb, getDb } from "../db";
import {
  normalizeModel,
  GeminiCollector,
  GEMINI_PROVIDER_ID,
  GEMINI_FREE_TIER,
  GEMINI_CATALOG_SNAPSHOT,
  GEMINI_SOURCE_CATALOG_ID,
  GEMINI_SOURCE_CATALOG_URL,
  GEMINI_SOURCE_CATALOG_API_ID,
  GEMINI_SOURCE_PRICING_ID,
  GEMINI_SOURCE_PRICING_URL,
  GEMINI_SOURCE_DEPRECATIONS_ID,
  GEMINI_SOURCE_RATELIMITS_ID,
  GEMINI_SOURCE_BILLING_ID,
  parseCatalog,
  type GeminiModel,
} from "../collectors/gemini";
import type { FetchLike } from "../collectors/openrouter";
import { runGeminiCollector } from "../collectors/run";
import { getModelView } from "../queries";
import {
  buildGeminiOfficialEvidence,
  GEMINI_CLAIM_TTL_MS,
  GEMINI_EVIDENCE_MODEL_IDS,
  parseGeminiLifecycle,
  parseGeminiPricing,
} from "../collectors/gemini-evidence";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mkModel(id: string, extra: Partial<GeminiModel> = {}): GeminiModel {
  return {
    name: `models/${id}`,
    displayName: id,
    inputTokenLimit: 1000000,
    outputTokenLimit: 8192,
    supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"],
    version: "1.0",
    ...extra,
  };
}

interface GeminiDocsFixture {
  modelsMarkdown: string;
  pricingMarkdown: string;
  deprecationsMarkdown: string;
}

function pricingSection(modelId: string, input = "Free of charge", output = "Free of charge"): string {
  return `## Pricing for \`${modelId}\`
{% tab title="Standard" %}
* Input price
  * ${input}
* Output price
  * ${output}
{% /tab %}
`;
}

function defaultGeminiDocs(): GeminiDocsFixture {
  const modelsMarkdown = `# Gemini API models
${GEMINI_EVIDENCE_MODEL_IDS.map((id) =>
  id === "gemini-2.5-flash-lite"
    ? `- \`${id}\`: This model is not deprecated; access is currently limited to users who have actively used Gemini 2.5 models in the past.`
    : `- \`${id}\`: Available through the Gemini API.`,
).join("\n")}
`;
  const pricingMarkdown = `# Gemini API pricing
${[
    pricingSection("gemini-2.5-flash-lite"),
    pricingSection("gemini-3.1-flash-lite"),
    pricingSection("gemini-3.5-flash-lite"),
    pricingSection("gemini-3.6-flash"),
    pricingSection("gemini-3.8-flash"),
  ].join("\n")}
`;
  const deprecationsMarkdown = `# Gemini API deprecations
- Requests for \`gemini-2.5-flash\` are automatically routed to \`gemini-3.5-flash-lite\` at the same rates.
- Requests for \`gemini-2.5-pro\` are automatically routed to \`gemini-3.8-flash\` at the same rates.
- Requests for \`gemini-3.5-flash\` are automatically routed to \`gemini-3.6-flash\`.
- Requests for \`gemini-3.7-flash\` are automatically routed to \`gemini-3.8-flash\`.
| \`gemini-3.1-flash-lite\` | February 20, 2026 | May 7, 2027 |
`;
  return { modelsMarkdown, pricingMarkdown, deprecationsMarkdown };
}

function catalogFetch(
  catalog: GeminiModel[],
  docs: Partial<GeminiDocsFixture> = {},
): FetchLike {
  const fixture = { ...defaultGeminiDocs(), ...docs };
  return async (url) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ models: catalog }),
    text: async () => {
      if (url.includes("models.md")) return fixture.modelsMarkdown;
      if (url.includes("pricing.md")) return fixture.pricingMarkdown;
      if (url.includes("deprecations.md")) return fixture.deprecationsMarkdown;
      return "";
    },
  });
}

function docsFetchFailing(
  source: "models" | "pricing" | "deprecations",
  docs: Partial<GeminiDocsFixture> = {},
): FetchLike {
  const fallback = catalogFetch([], docs);
  return async (url, init) => {
    if (url.includes(`${source}.md`)) throw new Error(`mock ${source} docs outage`);
    return fallback(url, init);
  };
}

function throwingFetch(err: Error): FetchLike {
  return async () => {
    throw err;
  };
}

function abortingFetch(): FetchLike {
  return (_url: string, init?: unknown) => {
    const signal = init !== null && typeof init === "object" && "signal" in init &&
      init.signal instanceof AbortSignal ? init.signal : undefined;
    return new Promise((_resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };
}

function requiredRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new Error("Expected a database row");
  return row;
}

function countValue(row: Record<string, unknown> | undefined): number {
  const value = row?.c;
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : 0;
}

// ---------------------------------------------------------------------------
// normalizeModel unit tests
// ---------------------------------------------------------------------------

describe("Gemini catalog parser", () => {
  it("narrows unknown catalog fields and ignores values with the wrong type", () => {
    expect(parseCatalog({
      models: [{
        name: "models/gemini-2.5-flash",
        displayName: 42,
        inputTokenLimit: "1000",
        supportedGenerationMethods: ["generateContent", null],
      }],
    })).toEqual([{
      name: "models/gemini-2.5-flash",
      displayName: undefined,
      description: undefined,
      inputTokenLimit: undefined,
      outputTokenLimit: undefined,
      supportedGenerationMethods: ["generateContent"],
      version: undefined,
      baseModelId: undefined,
      temperature: undefined,
      topP: undefined,
      topK: undefined,
      maxTemperature: undefined,
    }]);
  });
});

describe("Gemini exact-ID official evidence parsing", () => {
  it("keeps API listing, published pricing, and lifecycle as independent claims", () => {
    const docs = defaultGeminiDocs();
    const result = buildGeminiOfficialEvidence({
      modelIds: GEMINI_EVIDENCE_MODEL_IDS,
      apiCatalogIds: new Set(["gemini-3.6-flash"]),
      ...docs,
      now: new Date("2026-12-06T00:00:00.000Z"),
    });
    const flash = result.evidenceByModelId.get("gemini-2.5-flash")!;
    expect(flash.apiCatalogListed).toBe(false);
    expect(flash.lifecycle).toMatchObject({
      status: "deprecated_alias",
      replacementModelId: "gemini-3.5-flash-lite",
    });
    expect(flash.pricing).toMatchObject({
      status: "free",
      basis: "documented_alias",
      pricingModelId: "gemini-3.5-flash-lite",
    });
    expect(result.evidenceByModelId.get("gemini-2.5-flash-lite")?.lifecycle).toMatchObject({
      status: "current_restricted",
    });
    expect(result.evidenceByModelId.get("gemini-3.1-flash-lite")?.lifecycle).toMatchObject({
      status: "scheduled_shutdown",
      shutdownDate: "May 7, 2027",
    });
    expect(result.evidenceByModelId.get("gemini-3.1-flash-lite")?.evaluatedClaims).toEqual({
      catalogListing: true,
      pricing: true,
      lifecycle: true,
    });
    expect(result.evidenceByModelId.get("gemini-3.5-flash")?.pricing).toMatchObject({
      status: "unknown",
      pricingModelId: null,
    });
    expect(result.evidenceByModelId.get("gemini-3.5-flash")?.evaluatedClaims.pricing).toBe(true);

    expect(result.evidenceByModelId.get("gemini-3.8-flash")).toMatchObject({
      exactModelId: "gemini-3.8-flash",
      apiCatalogListed: false,
      publicDocsMentioned: true,
      evaluatedClaims: { catalogListing: true, pricing: true, lifecycle: true },
      pricing: {
        status: "free",
        pricingModelId: "gemini-3.8-flash",
        basis: "exact_id",
        input: "Free of charge",
        output: "Free of charge",
      },
      lifecycle: { status: "current" },
    });
  });

  it("does not evaluate claim absence from short or structurally incomplete docs", () => {
    const docs = defaultGeminiDocs();
    const result = buildGeminiOfficialEvidence({
      modelIds: ["gemini-3.5-flash"],
      apiCatalogIds: new Set(),
      modelsMarkdown: docs.modelsMarkdown,
      pricingMarkdown: "# Gemini API pricing\nInput price\nOutput price",
      deprecationsMarkdown: docs.deprecationsMarkdown,
    });
    expect(result.evidenceByModelId.get("gemini-3.5-flash")?.evaluatedClaims.pricing).toBe(false);

    const malformedExactSection = `${docs.pricingMarkdown}
## Pricing for \`gemini-3.5-flash\`
* Input price
  * undocumented
* Output price
  * undocumented
`;
    const malformed = buildGeminiOfficialEvidence({
      modelIds: ["gemini-3.5-flash"],
      apiCatalogIds: new Set(),
      modelsMarkdown: docs.modelsMarkdown,
      pricingMarkdown: malformedExactSection,
      deprecationsMarkdown: docs.deprecationsMarkdown,
    });
    expect(malformed.evidenceByModelId.get("gemini-3.5-flash")?.evaluatedClaims.pricing).toBe(false);
  });

  it("does not transfer replacement pricing to aliases without explicit rate language", () => {
    const docs = defaultGeminiDocs();
    expect(parseGeminiPricing(
      "gemini-3.5-flash",
      docs.pricingMarkdown,
      docs.deprecationsMarkdown,
    )).toMatchObject({
      status: "unknown",
      pricingModelId: null,
      basis: null,
    });
    expect(parseGeminiLifecycle(
      "gemini-3.5-flash",
      docs.modelsMarkdown,
      docs.deprecationsMarkdown,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({
      status: "deprecated_alias",
      replacementModelId: "gemini-3.6-flash",
    });
    expect(parseGeminiPricing(
      "gemini-3.7-flash",
      docs.pricingMarkdown,
      docs.deprecationsMarkdown,
    )).toMatchObject({
      status: "unknown",
      pricingModelId: null,
      basis: null,
    });
  });

  it("parses Google's wrapped redirect prose and two-column Free Tier price tables", () => {
    const deprecations = `# Deprecations
## Gemini 2.5 Flash models
\`gemini-2.5-flash\` is deprecated and is no longer available to select in Google
AI Studio. API requests to
\`gemini-2.5-flash\` automatically route to the replacement model,
[\`gemini-3.5-flash-lite\`](/docs/models/gemini-3.5-flash-lite) at
[Gemini 3.5 Flash-Lite rates](/docs/pricing#gemini-3.5-flash-lite).
Access to \`gemini-2.5-flash-lite\` requires prior Gemini 2.5 model usage.
\`gemini-2.5-flash-lite\` is not deprecated and remains available through the API.

## Gemini 3 models
| \`gemini-3.5-flash\` | May 19, 2026 | N/A | \`gemini-3.6-flash\` (\`gemini-3.5-flash\` is no longer available in Google AI Studio; the endpoint is not shutting down and automatically routes API requests to \`gemini-3.6-flash\`) |
`;
    const models = `# Models
## Gemini 2.5 Flash-Lite
Access to \`gemini-2.5-flash-lite\` requires prior Gemini 2.5 model usage.
\`gemini-2.5-flash-lite\` is not deprecated and remains available through the API.
`;
    const pricing = `# Pricing
## Gemini 3.5 Flash-Lite  {% id="gemini-3.5-flash-lite" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price (text, image, video)
  * Free of charge
  * $0.30
  ---
  * Output price (including thinking tokens)
  * Free of charge
  * $2.50
  {% /table %}
  {% /tab %}
{% /tabs %}
## Gemini 3.6 Flash  {% id="gemini-3.6-flash" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Input price
  * Free of charge
  * $0.75
  * Output price
  * Free of charge
  * $3.75
  {% /table %}
  {% /tab %}
{% /tabs %}
`;
    const flash = parseGeminiPricing("gemini-2.5-flash", pricing, deprecations);
    expect(flash).toMatchObject({
      status: "free",
      basis: "documented_alias",
      pricingModelId: "gemini-3.5-flash-lite",
    });
    expect(parseGeminiLifecycle(
      "gemini-2.5-flash-lite",
      models,
      deprecations,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({ status: "current_restricted" });

    const flashAlias = parseGeminiPricing("gemini-3.5-flash", pricing, deprecations);
    expect(flashAlias).toMatchObject({ status: "unknown", pricingModelId: null });
    expect(parseGeminiLifecycle(
      "gemini-3.5-flash",
      models,
      deprecations,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({
      status: "deprecated_alias",
      replacementModelId: "gemini-3.6-flash",
    });
  });

  it("keeps Google's multi-line lifecycle table cells scoped to the exact model row", () => {
    const deprecations = `{% table %}
  * Model
  * Release date
  * Shutdown date
  * Recommended replacement
  ---
  * \`gemini-3.5-flash\`
  * May 19, 2026
  * N/A
  * \`gemini-3.6-flash\` (\`gemini-3.5-flash\` is no longer available in Google AI Studio; the endpoint is not shutting down and automatically routes API requests to \`gemini-3.6-flash\`)
  ---
  * \`gemini-3.7-flash\`
  * August 13, 2026
  * N/A
  * \`gemini-3.8-flash\` (\`gemini-3.7-flash\` is no longer available in Google AI Studio; the endpoint is not shutting down and automatically routes API requests to \`gemini-3.8-flash\`)
  ---
  * \`gemini-3.1-flash-lite\`
  * May 7, 2026
  * May 7, 2027
  * \`gemini-3.5-flash-lite\`
  {% /table %}`;

    expect(parseGeminiLifecycle(
      "gemini-3.5-flash",
      "",
      deprecations,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({
      status: "deprecated_alias",
      replacementModelId: "gemini-3.6-flash",
      shutdownDate: "May 19, 2026",
    });
    expect(parseGeminiLifecycle(
      "gemini-3.7-flash",
      "",
      deprecations,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({
      status: "deprecated_alias",
      replacementModelId: "gemini-3.8-flash",
      shutdownDate: "August 13, 2026",
    });
    expect(parseGeminiLifecycle(
      "gemini-3.1-flash-lite",
      "- `gemini-3.1-flash-lite`: Listed in the public model docs.",
      deprecations,
      new Date("2026-12-06T00:00:00.000Z"),
    )).toMatchObject({
      status: "scheduled_shutdown",
      replacementModelId: "gemini-3.5-flash-lite",
      shutdownDate: "May 7, 2027",
    });
  });

  it("does not infer shutdown from a past date alone", () => {
    const lifecycle = parseGeminiLifecycle(
      "gemini-3.1-flash-lite",
      "- `gemini-3.1-flash-lite`: Listed in the public model docs.",
      "| `gemini-3.1-flash-lite` | February 20, 2026 | May 7, 2027 |",
      new Date("2028-01-01T00:00:00.000Z"),
    );
    expect(lifecycle).toMatchObject({
      status: "unknown",
      shutdownDate: "May 7, 2027",
    });
  });
});

describe("Gemini normalizeModel", () => {
  it("classifies a free-tier model with direct_api access, $0 pricing, no card", () => {
    const n = normalizeModel(mkModel("gemini-2.5-flash"));
    expect(n.isFree).toBe(true);
    expect(n.availability).not.toBeNull();
    const a = n.availability!;
    expect(a.accessType).toBe("direct_api");
    expect(a.isFree).toBe(true);
    expect(a.inputPricePerMillion).toBe(0);
    expect(a.outputPricePerMillion).toBe(0);
    expect(a.requiresApiKey).toBe(true);
    expect(a.requiresPaymentMethod).toBe(false);
    expect(a.requiresSignup).toBe(true);
    expect(a.apiFormat).toBe("gemini");
    expect(a.status).toBe("available");
  });

  it("does not invent a fixed per-model TPM or request quota", () => {
    const a = normalizeModel(mkModel("gemini-2.5-flash")).availability!;
    // Per-project limits are not inferred from the pricing claim.
    expect(a.rateLimitTpm).toBeNull();
    expect(a.rateLimitRpm).toBeNull();
    expect(a.dailyLimit).toBeNull();
    expect(a.free.reason).toMatch(/AI Studio|usage tier|not publish/i);
  });

  it("does NOT prefix the model id and matches the seed google availability id", () => {
    const n = normalizeModel(mkModel("gemini-2.5-flash"));
    expect(n.model.id).toBe("gemini-2.5-flash");
    expect(n.availability!.id).toBe("gemini-2.5-flash__google");
    expect(n.model.providerId).toBe("google");
  });

  it("derives multimodal vision support for chat models and text-only for embeddings", () => {
    const flash = normalizeModel(mkModel("gemini-2.5-flash")).model;
    expect(flash.visionSupport).toBe(true);
    expect(flash.inputModalities).toContain("image");

    const embed = normalizeModel(
      mkModel("gemini-embedding-2", { supportedGenerationMethods: ["embedContent"], outputTokenLimit: 0 })
    ).model;
    expect(embed.visionSupport).toBe(false);
    expect(embed.inputModalities).toEqual(["text"]);
  });

  it("classifies a paid-only model as NOT free", () => {
    const n = normalizeModel(mkModel("gemini-3.1-pro-preview"));
    expect(n.isFree).toBe(false);
    expect(n.availability).toBeNull();
    expect(n.free.isFree).toBe(false);
    expect(n.free.pricingClass).toBe("paid");
  });

  it("treats unknown models (not in the free-tier transcription) as unknown", () => {
    const n = normalizeModel(mkModel("gemini-xyz-unknown"));
    expect(n.isFree).toBe(false);
    expect(n.availability).toBeNull();
    expect(n.free.pricingClass).toBe("unknown");
  });

  it.each(["gemini-3.5-flash", "gemini-3.7-flash"])(
    "does not use bundled pricing to confirm free access for %s",
    (modelId) => {
      const normalized = normalizeModel(mkModel(modelId));
      expect(GEMINI_FREE_TIER[modelId]).toBeUndefined();
      expect(normalized.isFree).toBe(false);
      expect(normalized.availability).toBeNull();
      expect(normalized.free.pricingClass).toBe("unknown");
    },
  );

  it("tolerates unexpected/extra fields without throwing", () => {
    const raw = mkModel("gemini-2.5-flash", {
      // @ts-expect-error - intentionally unexpected field
      weirdField: "should be ignored",
      temperature: 0.7,
      topK: 40,
    });
    expect(() => normalizeModel(raw)).not.toThrow();
    expect(normalizeModel(raw).isFree).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// End-to-end run tests
// ---------------------------------------------------------------------------

describe("Gemini runGeminiCollector", () => {
  beforeEach(() => resetDb());
  afterEach(() => resetDb());

  it("reports the frozen model snapshot in a read-only dry run without writing it", async () => {
    const report = await runGeminiCollector({ dryRun: true });
    expect(report.status).toBe("success");
    expect(report.modelsDiscovered).toBe(GEMINI_CATALOG_SNAPSHOT.length);
    // gemini-3.1-pro-preview is paid-only, so it is excluded.
    expect(report.freeModels).toBeGreaterThan(0);
    expect(report.freeModels).toBeLessThan(report.modelsDiscovered);
    expect(report.warnings.some((w) => /snapshot/i.test(w))).toBe(true);
    expect(report.newFreeRoutes).toHaveLength(report.freeModels);

    const rows = getDb().prepare("SELECT * FROM availability WHERE provider_id = ? AND is_active = 1").all(GEMINI_PROVIDER_ID);
    expect(rows).toHaveLength(0);
  });

  it("does not persist the frozen snapshot as current data when live credentials are missing", async () => {
    const report = await runGeminiCollector({ apiKey: "" });

    expect(report.status).toBe("failed");
    expect(report.errorMessage).toMatch(/refusing to persist/i);
    expect(getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(GEMINI_PROVIDER_ID)?.c).toBe(0);
    expect(getDb().prepare("SELECT status FROM collector_runs WHERE collector = ?").get(GEMINI_PROVIDER_ID)?.status).toBe("failed");
  });

  it("uses a live fetch when an apiKey + fetchImpl are supplied", async () => {
    const catalog = [mkModel("gemini-2.5-flash")];
    const report = await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch(catalog) });
    expect(report.status).toBe("partial");
    expect(report.modelsDiscovered).toBe(1);
    expect(report.freeModels).toBeGreaterThan(1);
    expect(report.warnings.some((w) => /snapshot/i.test(w))).toBe(false);
  });

  it("links routes to the exact-ID catalog, pricing, lifecycle, rate-limit, and billing sources", async () => {
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch(GEMINI_CATALOG_SNAPSHOT) });
    const routes = getDb()
      .prepare("SELECT id FROM availability WHERE provider_id = ? AND is_active = 1")
      .all(GEMINI_PROVIDER_ID);
    expect(routes.length).toBeGreaterThan(0);
    const expectedSources = [
      GEMINI_SOURCE_CATALOG_ID,
      GEMINI_SOURCE_CATALOG_API_ID,
      GEMINI_SOURCE_PRICING_ID,
      GEMINI_SOURCE_DEPRECATIONS_ID,
      GEMINI_SOURCE_RATELIMITS_ID,
      GEMINI_SOURCE_BILLING_ID,
    ];
    for (const row of routes) {
      if (typeof row.id !== "string") continue;
      const linked = getDb()
        .prepare("SELECT source_id FROM availability_sources WHERE availability_id = ?")
        .all(row.id);
      const ids = linked.map((x) => x.source_id);
      for (const sid of expectedSources) expect(ids).toContain(sid);
    }
  });

  it("is idempotent: a second identical run adds nothing", async () => {
    const options = { apiKey: "k", fetchImpl: catalogFetch(GEMINI_CATALOG_SNAPSHOT) };
    const r1 = await runGeminiCollector(options);
    const r2 = await runGeminiCollector(options);
    expect(r2.modelsAdded).toBe(0);
    expect(r2.freeRoutesAdded).toBe(0);
    expect(r2.modelsChanged).toBe(0);
    expect(r2.freeRoutesRemoved).toBe(0);
    // The collector_runs table should have two runs.
    const runs = getDb().prepare("SELECT COUNT(*) AS c FROM collector_runs WHERE collector = ?").get(GEMINI_PROVIDER_ID);
    expect(countValue(runs)).toBe(2);
    expect(r1.status).toBe("partial");
  });

  it("keeps deprecated aliases active and refreshes their evidence on routine runs", async () => {
    const options = {
      apiKey: "k",
      fetchImpl: catalogFetch([
        mkModel("gemini-2.5-flash"),
        mkModel("gemini-2.5-pro"),
        mkModel("gemini-2.5-flash-lite"),
      ]),
    };
    const db = getDb();
    const aliasIds = ["gemini-2.5-flash__google", "gemini-2.5-pro__google"];
    const firstRunAt = new Date(Date.now() - 60_000);
    await runGeminiCollector({ ...options, now: firstRunAt });

    for (const id of aliasIds) {
      expect(db.prepare("SELECT is_active FROM availability WHERE id = ?").get(id))
        .toEqual({ is_active: 1 });
    }

    const refreshedAt = new Date();
    const refresh = await runGeminiCollector({ ...options, now: refreshedAt });
    expect(refresh.freeModels).toBeGreaterThan(0);
    expect(refresh.reactivatedFreeRoutes).not.toEqual(expect.arrayContaining(aliasIds));
    for (const id of aliasIds) {
      expect(db.prepare("SELECT is_active FROM availability WHERE id = ?").get(id))
        .toEqual({ is_active: 1 });
      expect(db.prepare(
        "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
      ).get(id)).toEqual({ observed_at: refreshedAt.toISOString() });
    }
    expect(refresh.newFreeRoutes).not.toEqual(expect.arrayContaining(aliasIds));
    expect(db.prepare(
      "SELECT COUNT(*) AS c FROM change_history WHERE entity_id IN (?, ?) AND field_changed = 'archived'",
    ).get(...aliasIds)).toMatchObject({ c: 0 });
    expect(db.prepare("SELECT is_active FROM availability WHERE id = 'gemini-2.5-flash-lite__google'").get())
      .toMatchObject({ is_active: 1 });
  });

  it("adds a new free model discovered in a later run", async () => {
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel("gemini-2.5-flash")]) });
    const catalog2 = [mkModel("gemini-2.5-flash"), mkModel("gemini-2.0-flash")];
    const r2 = await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch(catalog2) });
    expect(r2.newFreeRoutes).toContain("gemini-2.0-flash__google");
    expect(r2.freeRoutesAdded).toBe(1);
  });

  it("removes a non-target free route when it disappears from the successful catalog", async () => {
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel("gemini-2.0-flash")]) });
    // Run again with an empty catalog (model gone).
    const r2 = await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([]) });
    expect(r2.removedFreeRoutes).toContain("gemini-2.0-flash__google");
    const row = requiredRow(getDb().prepare("SELECT is_active, status FROM availability WHERE id = ?").get("gemini-2.0-flash__google"));
    expect(row.is_active).toBe(0);
    expect(row.status).toBe("unavailable");
  });

  it("withholds a formerly free route as unknown when exact-ID published pricing changes", async () => {
    const modelId = "gemini-2.5-flash-lite";
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel(modelId)]) });
    const docs = defaultGeminiDocs();
    const paidPricing = docs.pricingMarkdown.replace(
      pricingSection(modelId),
      pricingSection(modelId, "$0.10 per million tokens", "$0.40 per million tokens"),
    );
    const r2 = await runGeminiCollector({
      apiKey: "k",
      fetchImpl: catalogFetch([mkModel(modelId)], { pricingMarkdown: paidPricing }),
    });
    expect(r2.removedFreeRoutes).toContain(`${modelId}__google`);
    const row = requiredRow(getDb()
      .prepare("SELECT is_active, status, verification_notes FROM availability WHERE id = ?")
      .get(`${modelId}__google`));
    expect(row.is_active).toBe(0);
    expect(row.status).toBe("unknown");
    expect(row.verification_notes).toMatch(/may remain available as a paid route/i);
    const change = requiredRow(getDb()
      .prepare("SELECT field_changed FROM change_history WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(`${modelId}__google`));
    expect(change.field_changed).toBe("free_route_withheld");
  });

  it("records a rate-limit change when the published TPM changes", async () => {
    const modelId = "gemini-2.0-flash";
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel(modelId)]) });
    const prev = GEMINI_FREE_TIER[modelId];
    GEMINI_FREE_TIER[modelId] = { ...prev, tpm: 12345 };
    try {
      const r2 = await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel(modelId)]) });
      expect(r2.changedFreeRoutes.some((c) => c.id === `${modelId}__google`)).toBe(true);
      const row = requiredRow(getDb().prepare("SELECT rate_limit_tpm FROM availability WHERE id = ?").get(`${modelId}__google`));
      expect(row.rate_limit_tpm).toBe(12345);
    } finally {
      GEMINI_FREE_TIER[modelId] = prev;
    }
  });

  it("is failure-safe: a network error records a failed run and touches no rows", async () => {
    const before = getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(GEMINI_PROVIDER_ID);
    const report = await runGeminiCollector({ apiKey: "k", fetchImpl: throwingFetch(new Error("boom")) });
    expect(report.status).toBe("failed");
    expect(report.errorMessage).toMatch(/boom/);
    const after = getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(GEMINI_PROVIDER_ID);
    expect(countValue(after)).toBe(countValue(before));
    const runs = requiredRow(getDb().prepare("SELECT status FROM collector_runs WHERE collector = ? ORDER BY started_at DESC LIMIT 1").get(GEMINI_PROVIDER_ID));
    expect(runs.status).toBe("failed");
  });

  it("timeout (aborted fetch) is recorded as failed and writes nothing", async () => {
    // The mock fetch never settles on its own; only the collector's hard
    // timeout firing controller.abort() can reject it. This proves the
    // timeout wiring reaches the Gemini call site and that a hung provider
    // connection fails safely instead of hanging or writing partial data.
    const before = countValue(getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(GEMINI_PROVIDER_ID));
    const report = await runGeminiCollector({ apiKey: "k", fetchImpl: abortingFetch(), timeoutMs: 30, maxRetries: 0 });
    expect(report.status).toBe("failed");
    const after = countValue(getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(GEMINI_PROVIDER_ID));
    expect(after).toBe(before);
    const runs = requiredRow(getDb().prepare("SELECT status FROM collector_runs WHERE collector = ? ORDER BY started_at DESC LIMIT 1").get(GEMINI_PROVIDER_ID));
    expect(runs.status).toBe("failed");
  });

  it("refuses a suspiciously small catalog (partial response guard)", async () => {
    // Seed a prior large successful run so the guard arms.
    getDb()
      .prepare(
        "INSERT INTO collector_runs (id, collector, started_at, finished_at, status, dry_run, models_discovered, free_models, models_added, models_changed, models_removed, free_routes_added, free_routes_removed, error_count, warning_count, error_message, summary) VALUES (?,?,?,?,?,0,?,?,0,0,0,0,0,0,0,NULL,'')"
      )
      .run("run-seed", GEMINI_PROVIDER_ID, "2020-01-01T00:00:00Z", "2020-01-01T00:00:00Z", "success", 50, 10);
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel("gemini-2.5-flash")]) });
    const runs = requiredRow(getDb().prepare("SELECT status FROM collector_runs WHERE collector = ? ORDER BY started_at DESC LIMIT 1").get(GEMINI_PROVIDER_ID));
    expect(runs.status).toBe("failed");
    // No availability rows should have been written by the refused run.
    const rows = getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE data_origin = 'live_collector' AND provider_id = ?").get(GEMINI_PROVIDER_ID);
    expect(countValue(rows)).toBe(0);
  });

  it("treats an empty catalog as a removal sweep for legacy routes, while retaining documented Gemini IDs", async () => {
    await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([mkModel("gemini-2.0-flash")]) });
    const r2 = await runGeminiCollector({ apiKey: "k", fetchImpl: catalogFetch([]) });
    expect(r2.status).toBe("partial");
    expect(r2.removedFreeRoutes).toContain("gemini-2.0-flash__google");
    const alias = requiredRow(getDb()
      .prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get("gemini-2.5-flash__google"));
    expect(alias.is_active).toBe(1);
    expect(alias.status).toBe("available");
  });

  it("handles malformed catalog responses by recording a failed run", async () => {
    const badFetch: FetchLike = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ notModels: [] }), text: async () => "" });
    const report = await runGeminiCollector({ apiKey: "k", fetchImpl: badFetch });
    expect(report.status).toBe("failed");
    expect(report.errorMessage).toMatch(/Malformed|models/i);
  });

  it("dry run does not write rows", async () => {
    const report = await runGeminiCollector({ dryRun: true });
    expect(report.dryRun).toBe(true);
    const rows = getDb().prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ? AND data_origin = 'live_collector'").get(GEMINI_PROVIDER_ID);
    expect(countValue(rows)).toBe(0);
    expect(report.newFreeRoutes.length).toBeGreaterThan(0);
  });
});

describe("Gemini official evidence refresh", () => {
  beforeEach(() => resetDb());
  afterEach(() => resetDb());

  it("refreshes all exact-ID claims against legacy source rows without losing references or history", async () => {
    const db = getDb();
    const oldCatalogUrl = "https://ai.google.dev/gemini-api/docs/models";
    const pricingUrlOwnerId = "src-existing-pricing-owner";
    const oldHistoryId = "legacy-gemini-pricing-history";
    const oldTpmByModel: Record<(typeof GEMINI_EVIDENCE_MODEL_IDS)[number], number | null> = {
      "gemini-2.5-flash": 3_000_000,
      "gemini-2.5-flash-lite": 10_000_000,
      "gemini-2.5-pro": 5_000_000,
      "gemini-3.1-flash-lite": 10_000_000,
      "gemini-3.5-flash": 3_000_000,
      "gemini-3.5-flash-lite": 10_000_000,
      "gemini-3.6-flash": 3_000_000,
      "gemini-3.7-flash": 3_000_000,
      "gemini-3.8-flash": null,
    };

    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      db.prepare(
        `INSERT INTO availability
           (id, model_id, provider_id, access_type, rate_limit_tpm, status, is_active, data_origin, collection_mode)
         VALUES (?, ?, ?, 'direct_api', ?, 'available', 1, 'live_collector', 'live')`,
      ).run(
        `${modelId}__${GEMINI_PROVIDER_ID}`,
        modelId,
        GEMINI_PROVIDER_ID,
        oldTpmByModel[modelId],
      );
    }

    db.prepare(
      `INSERT INTO sources
         (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
       VALUES (?, ?, ?, ?, ?, 1, 'verified', '2026-12-06', '2026-12-06', ?)`,
    ).run(
      GEMINI_SOURCE_CATALOG_ID,
      oldCatalogUrl,
      "Legacy Gemini models source",
      "official_docs",
      GEMINI_PROVIDER_ID,
      "Existing production-era source row.",
    );
    db.prepare(
      `INSERT INTO sources
         (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
       VALUES (?, ?, ?, ?, ?, 0, 'unknown', '2026-12-05', '2026-12-05', ?)`,
    ).run(
      pricingUrlOwnerId,
      GEMINI_SOURCE_PRICING_URL,
      "Do not replace this existing source",
      "manual",
      "another-provider",
      "Owned by another source record.",
    );
    const pricingOwnerBefore = requiredRow(db.prepare(
      `SELECT id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes
         FROM sources WHERE id = ?`,
    ).get(pricingUrlOwnerId));

    // Existing links and history are intentionally keyed by the source ID.
    // Registration may update that row's URL, but must not delete/recreate it.
    db.prepare(
      "INSERT INTO availability_sources (availability_id, source_id, role) VALUES (?, ?, 'evidence')",
    ).run("gemini-2.5-flash__google", GEMINI_SOURCE_CATALOG_ID);
    db.prepare(
      `INSERT INTO availability_claim_evidence_history
         (id, availability_id, claim_key, previous_value_json, new_value_json, source_id, source_url, observed_at, confidence)
       VALUES (?, ?, 'pricing', NULL, ?, ?, ?, '2026-12-06T00:00:00.000Z', 'likely')`,
    ).run(
      oldHistoryId,
      "gemini-2.5-flash__google",
      JSON.stringify({ classification: "legacy" }),
      GEMINI_SOURCE_CATALOG_ID,
      oldCatalogUrl,
    );

    const now = new Date("2026-12-07T12:00:00.000Z");
    const options = {
      apiKey: "mock-key",
      now,
      fetchImpl: catalogFetch(GEMINI_EVIDENCE_MODEL_IDS.map((id) => mkModel(id))),
    };
    const firstRun = await runGeminiCollector(options);

    expect(firstRun.status).not.toBe("failed");
    expect(db.prepare("SELECT url FROM sources WHERE id = ?").get(GEMINI_SOURCE_CATALOG_ID))
      .toEqual({ url: GEMINI_SOURCE_CATALOG_URL });
    expect(db.prepare("SELECT source_id FROM availability_sources WHERE availability_id = ? AND source_id = ?")
      .get("gemini-2.5-flash__google", GEMINI_SOURCE_CATALOG_ID)).toEqual({
        source_id: GEMINI_SOURCE_CATALOG_ID,
      });
    expect(db.prepare("SELECT id, source_id, source_url FROM availability_claim_evidence_history WHERE id = ?")
      .get(oldHistoryId)).toEqual({
        id: oldHistoryId,
        source_id: GEMINI_SOURCE_CATALOG_ID,
        source_url: oldCatalogUrl,
      });
    expect(db.prepare(
      `SELECT id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes
         FROM sources WHERE id = ?`,
    ).get(pricingUrlOwnerId)).toEqual(pricingOwnerBefore);
    expect(db.prepare("SELECT 1 AS found FROM sources WHERE id = ?").get(GEMINI_SOURCE_PRICING_ID))
      .toBeUndefined();

    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      const claims = db.prepare(
        `SELECT claim_key, value_json, observed_at, source_id
           FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key`,
      ).all(`${modelId}__google`);
      expect(claims.map((claim) => claim.claim_key))
        .toEqual(["catalog_listing", "lifecycle", "pricing"]);
      expect(claims.every((claim) => claim.observed_at === now.toISOString())).toBe(true);

      for (const claim of claims) {
        const value = JSON.parse(claim.value_json as string) as Record<string, unknown>;
        const expectedSourceId = claim.claim_key === "catalog_listing"
          ? GEMINI_SOURCE_CATALOG_API_ID
          : claim.claim_key === "pricing"
            ? pricingUrlOwnerId
            : ["deprecated_alias", "scheduled_shutdown", "shutdown"].includes(String(value.status))
              ? GEMINI_SOURCE_DEPRECATIONS_ID
              : GEMINI_SOURCE_CATALOG_ID;
        expect(claim.source_id).toBe(expectedSourceId);
      }

      const linkedSources = db.prepare(
        "SELECT source_id FROM availability_sources WHERE availability_id = ?",
      ).all(`${modelId}__google`).map((row) => row.source_id);
      expect(linkedSources).toEqual(expect.arrayContaining([
        GEMINI_SOURCE_CATALOG_ID,
        GEMINI_SOURCE_CATALOG_API_ID,
        pricingUrlOwnerId,
        GEMINI_SOURCE_DEPRECATIONS_ID,
        GEMINI_SOURCE_RATELIMITS_ID,
        GEMINI_SOURCE_BILLING_ID,
      ]));
    }
    expect(db.prepare(
      "SELECT source_id FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
    ).get("gemini-2.5-flash__google")).toEqual({ source_id: pricingUrlOwnerId });
    expect(db.prepare(
      "SELECT free_quota_value, rate_limit_tpm FROM availability WHERE id = ?",
    ).get("gemini-2.5-flash__google")).toEqual({
      free_quota_value: null,
      rate_limit_tpm: null,
    });

    const secondRun = await runGeminiCollector(options);
    expect(secondRun.status).not.toBe("failed");
    expect(db.prepare("SELECT COUNT(*) AS c FROM sources WHERE url = ?").get(GEMINI_SOURCE_CATALOG_URL))
      .toEqual({ c: 1 });
    expect(db.prepare("SELECT COUNT(*) AS c FROM sources WHERE url = ?").get(GEMINI_SOURCE_PRICING_URL))
      .toEqual({ c: 1 });
    expect(db.prepare("SELECT id FROM availability_claim_evidence_history WHERE id = ?").get(oldHistoryId))
      .toEqual({ id: oldHistoryId });
    expect(countValue(db.prepare(
      "SELECT COUNT(*) AS c FROM availability_claim_evidence_history WHERE availability_id = ?",
    ).get("gemini-2.5-flash__google"))).toBe(4);

    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      const claims = db.prepare(
        "SELECT claim_key, value_json, observed_at FROM availability_claim_evidence WHERE availability_id = ?",
      ).all(`${modelId}__google`);
      expect(claims).toHaveLength(3);
      for (const claim of claims) {
        const value = JSON.parse(claim.value_json as string) as Record<string, unknown>;
        expect(value.exactModelId).toBe(modelId);
        expect(claim.observed_at).toBe(now.toISOString());
      }
      expect(countValue(db.prepare(
        "SELECT COUNT(*) AS c FROM availability_claim_evidence_history WHERE availability_id = ?",
      ).get(`${modelId}__google`))).toBe(modelId === "gemini-2.5-flash" ? 4 : 3);
    }

    for (const modelId of ["gemini-3.5-flash", "gemini-3.7-flash"]) {
      const pricing = JSON.parse(requiredRow(db.prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
      ).get(`${modelId}__google`)).value_json as string);
      expect(pricing).toMatchObject({ classification: "unknown", publishedFreeTier: false });
      expect(db.prepare("SELECT is_active, status FROM availability WHERE id = ?").get(`${modelId}__google`))
        .toMatchObject({ is_active: 0, status: "unknown" });
    }

    const lifecycle = JSON.parse(requiredRow(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).get("gemini-3.1-flash-lite__google")).value_json as string);
    expect(lifecycle).toMatchObject({
      exactModelId: "gemini-3.1-flash-lite",
      status: "scheduled_shutdown",
      shutdownDate: "May 7, 2027",
    });
  });

  it("records current exact-ID catalog, pricing, and lifecycle evidence for all nine routes", async () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const report = await runGeminiCollector({
      apiKey: "mock-key",
      now,
      fetchImpl: catalogFetch([
        mkModel("gemini-2.5-flash-lite"),
        mkModel("gemini-3.6-flash"),
      ]),
    });
    expect(report.status).toBe("partial");

    const db = getDb();
    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      const availabilityId = `${modelId}__google`;
      const claims = db.prepare(
        `SELECT claim_key, value_json, source_id, observed_at, freshness_ttl_ms, source_url
           FROM availability_claim_evidence
          WHERE availability_id = ? ORDER BY claim_key`,
      ).all(availabilityId);
      expect(claims.map((claim) => claim.claim_key)).toEqual(["catalog_listing", "lifecycle", "pricing"]);
      for (const claim of claims) {
        expect(claim.observed_at).toBe(now.toISOString());
        expect(claim.freshness_ttl_ms).toBe(GEMINI_CLAIM_TTL_MS);
        expect(claim.source_url).toMatch(/^https:\/\/(generativelanguage\.googleapis\.com|aistudio\.google\.com)/);
      }
    }

    const aliasListing = JSON.parse(requiredRow(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
    ).get("gemini-2.5-flash__google")).value_json as string);
    expect(aliasListing).toMatchObject({ exactModelId: "gemini-2.5-flash", listed: false });

    const aliasPricing = JSON.parse(requiredRow(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
    ).get("gemini-2.5-flash__google")).value_json as string);
    expect(aliasPricing).toMatchObject({
      classification: "free_tier_via_redirect",
      pricingBasis: "documented_alias",
      pricingModelId: "gemini-3.5-flash-lite",
    });

    const noTransferPricing = JSON.parse(requiredRow(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
    ).get("gemini-3.5-flash__google")).value_json as string);
    expect(noTransferPricing).toMatchObject({
      classification: "unknown",
      publishedFreeTier: false,
    });

    const restricted = requiredRow(db.prepare(
      "SELECT is_active, status FROM availability WHERE id = ?",
    ).get("gemini-2.5-flash-lite__google"));
    expect(restricted).toMatchObject({ is_active: 1, status: "limited" });

    const scheduledLifecycle = JSON.parse(requiredRow(db.prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).get("gemini-3.1-flash-lite__google")).value_json as string);
    expect(scheduledLifecycle).toMatchObject({
      status: "scheduled_shutdown",
      shutdownDate: "May 7, 2027",
    });

    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      const linked = db.prepare(
        "SELECT source_id FROM availability_sources WHERE availability_id = ?",
      ).all(`${modelId}__google`).map((row) => row.source_id);
      expect(linked).toContain(GEMINI_SOURCE_CATALOG_API_ID);
      expect(linked).toContain(GEMINI_SOURCE_PRICING_ID);
      expect(linked).toContain(GEMINI_SOURCE_DEPRECATIONS_ID);
    }
  });

  it("keeps a documented API alias active when the project catalog omits its exact ID", async () => {
    await runGeminiCollector({
      apiKey: "mock-key",
      fetchImpl: catalogFetch([mkModel("gemini-2.5-flash")]),
    });
    const next = await runGeminiCollector({
      apiKey: "mock-key",
      fetchImpl: catalogFetch([]),
    });
    expect(next.status).toBe("partial");

    const route = requiredRow(getDb().prepare(
      "SELECT is_active, status FROM availability WHERE id = ?",
    ).get("gemini-2.5-flash__google"));
    expect(route).toMatchObject({ is_active: 1, status: "available" });
    expect(getModelView("gemini-2.5-flash")).toMatchObject({
      routes: [],
      archivedRoutes: [
        { availability: { id: "gemini-2.5-flash__google", isActive: true } },
      ],
    });
    const listing = JSON.parse(requiredRow(getDb().prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
    ).get("gemini-2.5-flash__google")).value_json as string);
    expect(listing.listed).toBe(false);
  });

  it("withholds an exact route as unknown when a complete docs response lacks its pricing", async () => {
    const docs = defaultGeminiDocs();
    const pricingMarkdown = docs.pricingMarkdown.replace(pricingSection("gemini-3.6-flash"), "");
    const now = new Date();
    const report = await runGeminiCollector({
      apiKey: "mock-key",
      now,
      fetchImpl: catalogFetch([
        mkModel("gemini-3.6-flash"),
        mkModel("gemini-3.5-flash-lite"),
      ], { pricingMarkdown }),
    });
    expect(report.status).toBe("partial");
    expect(report.warnings.join(" ")).toContain("gemini-3.6-flash");

    const db = getDb();
    expect(db.prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get("gemini-3.6-flash__google")).toMatchObject({ is_active: 0, status: "unknown" });
    expect(db.prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get("gemini-3.5-flash-lite__google")).toMatchObject({ is_active: 1, status: "available" });
    expect(db.prepare(
      "SELECT COUNT(*) AS c FROM availability_claim_evidence WHERE availability_id = ?",
    ).get("gemini-3.6-flash__google")).toMatchObject({ c: 3 });
    const pricingClaim = requiredRow(db.prepare(
      "SELECT value_json, observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
    ).get("gemini-3.6-flash__google"));
    expect(JSON.parse(pricingClaim.value_json as string)).toMatchObject({
      classification: "unknown",
      publishedFreeTier: false,
    });
    expect(pricingClaim.observed_at).toBe(now.toISOString());
  });

  it("retains an unevaluable pricing observation while independently refreshing catalog and lifecycle claims", async () => {
    const modelId = "gemini-2.5-flash-lite";
    const firstObservedAt = new Date(Date.now() - 30 * 60_000);
    await runGeminiCollector({
      apiKey: "mock-key",
      now: firstObservedAt,
      fetchImpl: catalogFetch([mkModel(modelId)]),
    });
    const db = getDb();
    const beforeClaims = db.prepare(
      "SELECT claim_key, value_json, observed_at, freshness_ttl_ms FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(`${modelId}__google`);
    const beforeAvailability = db.prepare(
      "SELECT is_active, status, last_verified_at FROM availability WHERE id = ?",
    ).get(`${modelId}__google`);

    const refreshedAt = new Date();
    const partial = await runGeminiCollector({
      apiKey: "mock-key",
      now: refreshedAt,
      fetchImpl: catalogFetch([mkModel(modelId)]),
      officialDocsFetchImpl: docsFetchFailing("pricing"),
      maxRetries: 0,
    });
    expect(partial.status).toBe("partial");
    expect(partial.warnings.join(" ")).toContain("pricing: mock pricing docs outage");
    const afterClaims = db.prepare(
      "SELECT claim_key, value_json, observed_at, freshness_ttl_ms FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(`${modelId}__google`);
    const beforeByKey = new Map(beforeClaims.map((claim) => [claim.claim_key, claim]));
    const afterByKey = new Map(afterClaims.map((claim) => [claim.claim_key, claim]));
    expect(afterByKey.get("pricing")).toEqual(beforeByKey.get("pricing"));
    expect(afterByKey.get("catalog_listing")?.observed_at).toBe(refreshedAt.toISOString());
    expect(afterByKey.get("lifecycle")?.observed_at).toBe(refreshedAt.toISOString());
    expect(db.prepare(
      "SELECT is_active, status, last_verified_at FROM availability WHERE id = ?",
    ).get(`${modelId}__google`)).toEqual(beforeAvailability);
  });

  it("does not extend an expired unevaluable claim while refreshing other claims", async () => {
    const modelId = "gemini-2.5-flash-lite";
    const now = new Date();
    const oldObservation = new Date(now.getTime() - GEMINI_CLAIM_TTL_MS - 60_000);
    await runGeminiCollector({
      apiKey: "mock-key",
      now: oldObservation,
      fetchImpl: catalogFetch([mkModel(modelId)]),
    });
    const route = getModelView(modelId)?.routes.find((item) => item.availability.providerId === GEMINI_PROVIDER_ID);
    expect(route?.claimEvidence.every((claim) => claim.freshness === "stale")).toBe(true);
    expect(route?.freshness).toBe("stale");
    const before = getDb().prepare(
      "SELECT claim_key, observed_at FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(`${modelId}__google`);

    const failed = await runGeminiCollector({
      apiKey: "mock-key",
      now,
      fetchImpl: catalogFetch([mkModel(modelId)]),
      officialDocsFetchImpl: docsFetchFailing("pricing"),
      maxRetries: 0,
    });
    expect(failed.status).toBe("partial");
    const after = getDb().prepare(
      "SELECT claim_key, observed_at FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(`${modelId}__google`);
    expect(after.find((claim) => claim.claim_key === "pricing")?.observed_at)
      .toBe(before.find((claim) => claim.claim_key === "pricing")?.observed_at);
    expect(after.find((claim) => claim.claim_key === "catalog_listing")?.observed_at)
      .toBe(now.toISOString());
    expect(after.find((claim) => claim.claim_key === "lifecycle")?.observed_at)
      .toBe(now.toISOString());
    const staleRoute = getModelView(modelId)?.routes.find((item) => item.availability.providerId === GEMINI_PROVIDER_ID);
    expect(staleRoute?.freshness).toBe("stale");
  });

  it("preserves human verification and history when automated pricing no longer confirms free access", async () => {
    const modelId = "gemini-2.5-flash-lite";
    const availabilityId = `${modelId}__google`;
    await runGeminiCollector({
      apiKey: "mock-key",
      fetchImpl: catalogFetch([mkModel(modelId)]),
    });
    const db = getDb();
    db.prepare(
      `UPDATE availability
          SET data_origin='production', verification_method='manual',
              verification_confidence='verified', verified_by='human-reviewer'
        WHERE id=?`,
    ).run(availabilityId);
    db.prepare(
      `INSERT INTO verification_history
        (id, availability_id, model_id, provider_id, verified_by, verified_at,
         previous_confidence, previous_status, new_confidence, new_status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "gemini-human-review",
      availabilityId,
      modelId,
      GEMINI_PROVIDER_ID,
      "human-reviewer",
      "2026-12-01",
      "likely",
      "available",
      "verified",
      "available",
      "Human review before automated pricing refresh.",
    );
    const historyBefore = countValue(db.prepare(
      "SELECT COUNT(*) AS c FROM verification_history WHERE availability_id = ? AND verified_by = 'collector:google'",
    ).get(availabilityId));

    const docs = defaultGeminiDocs();
    const pricingMarkdown = docs.pricingMarkdown.replace(
      pricingSection(modelId),
      pricingSection(modelId, "$0.10 per million tokens", "$0.40 per million tokens"),
    );
    const report = await runGeminiCollector({
      apiKey: "mock-key",
      fetchImpl: catalogFetch([mkModel(modelId)], { pricingMarkdown }),
    });
    expect(report.removedFreeRoutes).toContain(availabilityId);
    expect(db.prepare(
      `SELECT is_active, status, data_origin, verification_method,
              verification_confidence, verified_by
         FROM availability WHERE id=?`,
    ).get(availabilityId)).toEqual({
      is_active: 0,
      status: "unknown",
      data_origin: "production",
      verification_method: "manual",
      verification_confidence: "verified",
      verified_by: "human-reviewer",
    });
    expect(db.prepare(
      "SELECT COUNT(*) AS c FROM verification_history WHERE id = 'gemini-human-review'",
    ).get()).toMatchObject({ c: 1 });
    expect(countValue(db.prepare(
      "SELECT COUNT(*) AS c FROM verification_history WHERE availability_id = ? AND verified_by = 'collector:google'",
    ).get(availabilityId))).toBe(historyBefore + 1);
  });

  it("only marks an explicitly shut-down route unavailable; future shutdown dates stay limited/current", async () => {
    const modelId = "gemini-3.1-flash-lite";
    const futureRun = await runGeminiCollector({
      apiKey: "mock-key",
      now: new Date("2026-12-06T00:00:00.000Z"),
      fetchImpl: catalogFetch([mkModel(modelId)]),
    });
    expect(futureRun.status).toBe("partial");
    expect(getDb().prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get(`${modelId}__google`)).toMatchObject({ is_active: 1, status: "available" });

    const docs = defaultGeminiDocs();
    const deprecationsMarkdown = docs.deprecationsMarkdown.replace(
      `| \`${modelId}\` | February 20, 2026 | May 7, 2027 |`,
      `| \`${modelId}\` | February 20, 2026 | May 7, 2027 — Shut down |`,
    );
    await runGeminiCollector({
      apiKey: "mock-key",
      now: new Date("2028-01-01T00:00:00.000Z"),
      fetchImpl: catalogFetch([mkModel(modelId)], { deprecationsMarkdown }),
    });
    expect(getDb().prepare("SELECT is_active, status FROM availability WHERE id = ?")
      .get(`${modelId}__google`)).toMatchObject({ is_active: 0, status: "unavailable" });
    const lifecycle = JSON.parse(requiredRow(getDb().prepare(
      "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'lifecycle'",
    ).get(`${modelId}__google`)).value_json as string);
    expect(lifecycle.status).toBe("shutdown");
  });
});
