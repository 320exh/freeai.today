import { beforeEach, describe, expect, it } from "vitest";
import {
  normalizeSambaNovaModel,
  parseSambaNovaCatalog,
  parseSambaNovaFreeTierMarkdown,
  parseSambaNovaModelsMarkdown,
  SAMBANOVA_CATALOG_SNAPSHOT,
  SAMBANOVA_CLAIM_TTL_MS,
  SAMBANOVA_FREE_TIER,
  SAMBANOVA_MODELS_API_URL,
  SAMBANOVA_MODELS_DOC_URL,
  SAMBANOVA_PROVIDER_ID,
  SAMBANOVA_RATE_LIMITS_URL,
  SambaNovaCollector,
  type SambaNovaModel,
} from "@/lib/collectors/sambanova";
import type { FetchLike } from "@/lib/collectors/openrouter";
import { runSambaNovaCollector } from "@/lib/collectors/run";
import { getDb, resetDb } from "@/lib/db";

// Synthetic fixture copied from the official documentation's table shape.
const FREE_TIER_MARKDOWN = `
# SambaNova model rate limits
> [tab] Developer Tier
> | **Developer** | **Model ID** | **Requests per minute (RPM)** | **Requests per day (RPD)** |
> | :- | :- | :- | :- |
> | **OpenAI** | \`gpt-oss-120b\` | 60 | 12000 |
***
> [tab] Free Tier
>
> | **Developer** | **Model ID** | **RPM** | **RPD** | **TPD** |
> | :- | :- | :- | :- | :- |
> | **OpenAI** | \`gpt-oss-120b\` | 20 | 20 | 200000 |
> | **Google** | \`gemma-4-31B-it\` | 20 | 20 | 200000 |
***
## Rate limit response headers
`;

const MODELS_MARKDOWN = `
# SambaCloud models overview and specifications

SambaCloud currently supports the following models for all developer accounts.
All SambaCloud models are **Preview** models: they are intended for evaluation
purposes and developer experimentation only, and should not be used in production
environments. These models have limited capacity and may be removed at short notice.

| **Developer** | **Model ID** | **Context length** | **Supported modalities** |
| :- | :- | :- | :- |
| **OpenAI** | \`gpt-oss-120b\` | 128k tokens | Text |
| **Google** | \`gemma-4-31B-it\` | 128k tokens | Text, Image |
`;

const LIVE_MODELS: SambaNovaModel[] = [
  {
    id: "gpt-oss-120b",
    owned_by: "SambaNova",
    context_length: 128000,
    max_completion_tokens: 4096,
  },
  {
    id: "gemma-4-31B-it",
    owned_by: "SambaNova",
    context_length: 128000,
    max_completion_tokens: 4096,
  },
  { id: "GLM-5.3", owned_by: "SambaNova" },
];

function response(jsonBody: unknown, textBody = "") {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => jsonBody,
    text: async () => textBody,
  };
}

function liveFetch(
  models: SambaNovaModel[] = LIVE_MODELS,
  markdown = FREE_TIER_MARKDOWN,
  modelsMarkdown = MODELS_MARKDOWN,
): FetchLike {
  return async (url, init) => {
    if (url === SAMBANOVA_MODELS_API_URL) {
      const headers = (init as { headers?: Record<string, string> } | undefined)?.headers;
      expect(headers?.Authorization).toBe("Bearer local-test-key");
      return response({
        data: models.map((model) => ({
          id: model.id,
          owned_by: model.owned_by,
          context_length: model.context_length,
          max_completion_tokens: model.max_completion_tokens,
        })),
      });
    }
    if (url === SAMBANOVA_RATE_LIMITS_URL) return response(null, markdown);
    if (url === SAMBANOVA_MODELS_DOC_URL) return response(null, modelsMarkdown);
    throw new Error(`Unexpected test URL: ${url}`);
  };
}

function row(value: unknown): Record<string, unknown> {
  expect(value).toBeTruthy();
  return value as Record<string, unknown>;
}

describe("SambaNova catalog and Free Tier source parsing", () => {
  it("parses only the Free Tier table and keeps TPD distinct from TPM", () => {
    const result = parseSambaNovaFreeTierMarkdown(FREE_TIER_MARKDOWN);
    expect(result.status).toBe("parsed");
    expect(result.entries).toEqual([
      { id: "gpt-oss-120b", developer: "OpenAI", rpm: 20, rpd: 20, tpd: 200000 },
      { id: "gemma-4-31B-it", developer: "Google", rpm: 20, rpd: 20, tpd: 200000 },
    ]);
  });

  it("fails closed on missing, truncated, empty, malformed, and duplicate source tables", () => {
    expect(parseSambaNovaFreeTierMarkdown("").status).toBe("failed");
    expect(parseSambaNovaFreeTierMarkdown("# no Free Tier table").status).toBe("failed");
    expect(parseSambaNovaFreeTierMarkdown("> [tab] Free Tier\n| Model ID | RPM | RPD | TPD |\n| :- | :- | :- | :- |\n| x | 1 | 1 | 2 |").status).toBe("partial");
    expect(
      parseSambaNovaFreeTierMarkdown(
        FREE_TIER_MARKDOWN.replace(
          "> | **Google** | `gemma-4-31B-it` | 20 | 20 | 200000 |",
          "> | **OpenAI** | `gpt-oss-120b` | 20 | 20 | 200000 |",
        ),
      ).status,
    ).toBe("failed");
  });

  it("parses exact model IDs and treats the Preview and capacity claims independently", () => {
    expect(parseSambaNovaModelsMarkdown(MODELS_MARKDOWN)).toMatchObject({
      status: "parsed",
      modelIds: ["gpt-oss-120b", "gemma-4-31B-it"],
      previewRestriction: "confirmed",
      capacityRestriction: "confirmed",
    });
    expect(
      parseSambaNovaModelsMarkdown(
        MODELS_MARKDOWN.replace(
          "These models have limited capacity and may be removed at short notice.",
          "",
        ),
      ),
    ).toMatchObject({
      status: "parsed",
      previewRestriction: "confirmed",
      capacityRestriction: "unknown",
    });
    expect(parseSambaNovaModelsMarkdown("# truncated model page").status).toBe("failed");
  });

  it("validates catalog shape, nonempty IDs, positive optional limits, and duplicates", () => {
    expect(parseSambaNovaCatalog({ data: [{ id: "gpt-oss-120b", context_length: 128000 }] })).toEqual([
      { id: "gpt-oss-120b", owned_by: undefined, context_length: 128000, max_completion_tokens: undefined },
    ]);
    expect(() => parseSambaNovaCatalog({ models: [] })).toThrow("missing `data` array");
    expect(() => parseSambaNovaCatalog({ data: [] })).toThrow("Empty SambaNova catalog");
    expect(() => parseSambaNovaCatalog({ data: [{ id: "" }] })).toThrow("missing model id");
    expect(() => parseSambaNovaCatalog({ data: [{ id: "x" }, { id: "x" }] })).toThrow("duplicate model id");
    expect(() => parseSambaNovaCatalog({ data: [{ id: "x", context_length: -1 }] })).toThrow("context_length");
  });

  it("normalizes direct free-tier routes without inventing token prices or TPM", () => {
    for (const [id, entry] of Object.entries(SAMBANOVA_FREE_TIER)) {
      const normalized = normalizeSambaNovaModel({ id }, entry, "frozen");
      expect(normalized.isFree).toBe(true);
      expect(normalized.model.providerId).toBe(SAMBANOVA_PROVIDER_ID);
      expect(normalized.availability).toMatchObject({
        id: `${id}__${SAMBANOVA_PROVIDER_ID}`,
        accessType: "direct_api",
        inputPricePerMillion: null,
        outputPricePerMillion: null,
        freeQuotaValue: null,
        freeQuotaUnit: null,
        freeQuotaPeriod: null,
        rateLimitRpm: null,
        rateLimitTpm: null,
        dailyLimit: null,
        requiresPaymentMethod: false,
        paymentRequirementKnown: false,
        collectionMode: "frozen",
      });
    }
  });

  it("does not classify catalog-only models as free", () => {
    const collector = new SambaNovaCollector();
    const normalized = collector.normalizeRecord({ id: "GLM-5.3" });
    expect(normalized.isFree).toBe(false);
    expect(normalized.free.pricingClass).toBe("unknown");
    expect(normalized.availability).toBeNull();
  });

  it("uses only official snapshot IDs when no live catalog has been prepared", async () => {
    const collector = new SambaNovaCollector();
    expect((await collector.discover()).map((model) => model.externalId)).toEqual(
      SAMBANOVA_CATALOG_SNAPSHOT.map((model) => model.id),
    );
    expect(collector.normalizeRecord(SAMBANOVA_CATALOG_SNAPSHOT[0]).model.contextWindow).toBe(128000);
  });
});

describe("SambaNova collector persistence and failure safety", () => {
  beforeEach(() => resetDb());

  it("uses a clearly labeled snapshot in dry-run mode without any provider requests or writes", async () => {
    const noNetwork = (() => {
      throw new Error("unexpected provider request");
    }) as unknown as FetchLike;
    const report = await runSambaNovaCollector({
      dryRun: true,
      apiKey: "",
      fetchImpl: noNetwork,
    });

    expect(report.status).toBe("success");
    expect(report.modelsDiscovered).toBe(SAMBANOVA_CATALOG_SNAPSHOT.length);
    expect(report.freeModels).toBe(2);
    expect(report.warnings.join(" ")).toContain("bundled official snapshot");
    expect(row(getDb().prepare("SELECT COUNT(*) AS count FROM availability").get()).count).toBe(0);
    expect(row(getDb().prepare("SELECT COUNT(*) AS count FROM sources").get()).count).toBe(0);
  });

  it("intersects the authenticated catalog with Free Tier docs, stores correct quotas and provenance, and is idempotent", async () => {
    const options = {
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    };
    const first = await runSambaNovaCollector(options);

    expect(first.status).toBe("success");
    expect(first.modelsDiscovered).toBe(3);
    expect(first.freeModels).toBe(2);
    expect(first.freeRoutesAdded).toBe(2);
    expect(first.warnings.join(" ")).toContain("does not establish account tier");
    expect(first.warnings.join(" ")).not.toContain("assumed to belong");

    const db = getDb();
    expect(
      row(
        db.prepare("SELECT * FROM collector_runs WHERE collector = ? ORDER BY started_at DESC LIMIT 1")
          .get(SAMBANOVA_PROVIDER_ID),
      ),
    ).toMatchObject({
      collector: SAMBANOVA_PROVIDER_ID,
      status: "success",
      models_discovered: 3,
      free_models: 2,
      free_routes_added: 2,
    });
    const availability = row(
      db.prepare("SELECT * FROM availability WHERE id = ?").get("gpt-oss-120b__sambanova"),
    );
    expect(availability).toMatchObject({
      access_type: "direct_api",
      free_quota_value: null,
      free_quota_unit: null,
      free_quota_period: null,
      rate_limit_rpm: null,
      rate_limit_tpm: null,
      daily_limit: null,
      input_price_per_million: null,
      output_price_per_million: null,
      requires_payment_method: 0,
      payment_requirement_known: 0,
      data_origin: "live_collector",
      collection_mode: "live",
    });
    const evidenceRows = db.prepare(
      "SELECT claim_key, value_json, freshness_ttl_ms FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all("gpt-oss-120b__sambanova") as {
      claim_key: string;
      value_json: string;
      freshness_ttl_ms: number;
    }[];
    expect(evidenceRows.map((entry) => entry.claim_key)).toEqual([
      "account_eligibility",
      "capacity_restriction",
      "catalog_listing",
      "free_plan_inclusion",
      "preview_restriction",
      "pricing",
    ]);
    expect(evidenceRows.every((entry) => entry.freshness_ttl_ms === SAMBANOVA_CLAIM_TTL_MS)).toBe(true);
    const claimValues = Object.fromEntries(
      evidenceRows.map((entry) => [entry.claim_key, JSON.parse(entry.value_json)]),
    );
    expect(claimValues.catalog_listing).toEqual({
      exactModelId: "gpt-oss-120b",
      listed: true,
      scope: "configured_api_key_catalog",
    });
    expect(claimValues.free_plan_inclusion.rateLimits).toEqual({
      rpm: 20,
      rpd: 20,
      tpd: 200000,
      tpdUnit: "tokens/day",
    });
    expect(claimValues.account_eligibility).toMatchObject({
      status: "unknown",
      evaluation: "checked",
      accountTier: "unknown",
      paymentMethod: "unknown",
    });
    expect(claimValues.pricing).toMatchObject({
      classification: "unknown",
      perTokenPricing: "unknown",
      evaluation: "checked",
    });
    expect(JSON.stringify(claimValues)).not.toContain("local-test-key");
    expect(
      row(db.prepare("SELECT * FROM models WHERE id = ?").get("gemma-4-31B-it")).vision_support,
    ).toBe(1);
    expect(
      row(
        db.prepare("SELECT COUNT(*) AS count FROM availability_sources WHERE availability_id = ?")
          .get("gpt-oss-120b__sambanova"),
      ).count,
    ).toBe(3);

    const historyBefore = row(db.prepare("SELECT COUNT(*) AS count FROM change_history").get()).count;
    const second = await runSambaNovaCollector(options);
    expect(second.status).toBe("success");
    expect(second.freeRoutesAdded).toBe(0);
    expect(second.freeRoutesRemoved).toBe(0);
    expect(second.changedFreeRoutes).toHaveLength(0);
    expect(second.changedModels).toHaveLength(0);
    expect(row(db.prepare("SELECT COUNT(*) AS count FROM change_history").get()).count).toBe(historyBefore);
  });

  it("does not persist the frozen fallback, then imports live catalog metadata", async () => {
    const frozenFallback = await runSambaNovaCollector({
      apiKey: "",
      now: new Date("2026-12-03T12:00:00.000Z"),
    });
    expect(frozenFallback.status).toBe("failed");
    expect(frozenFallback.errorMessage).toMatch(/refusing to persist/i);
    const db = getDb();
    expect(
      row(db.prepare("SELECT COUNT(*) AS count FROM availability WHERE provider_id = ?").get(SAMBANOVA_PROVIDER_ID))
        .count,
    ).toBe(0);

    db.prepare(`
      INSERT INTO availability (
        id, model_id, provider_id, access_type, status, is_active, source_url,
        last_verified_at, verification_method, verification_confidence,
        data_origin, collection_mode
      ) VALUES (
        'gpt-oss-120b__sambanova', 'gpt-oss-120b', 'sambanova',
        'direct_api', 'available', 0, 'https://docs.sambanova.ai/models',
        '2026-08-15', 'manual', 'likely', 'seed', 'frozen'
      )
    `).run();
    const firstLive = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });
    expect(firstLive.reactivatedFreeRoutes).toContain("gpt-oss-120b__sambanova");
    expect(
      row(db.prepare("SELECT * FROM availability WHERE id = ?").get("gpt-oss-120b__sambanova")),
    ).toMatchObject({ is_active: 1, data_origin: "live_collector", collection_mode: "live" });

    const changedCatalog = LIVE_MODELS.map((model) =>
      model.id === "gpt-oss-120b"
        ? { ...model, context_length: 131072, max_completion_tokens: 8192 }
        : model,
    );
    const report = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(changedCatalog),
      now: new Date("2026-12-03T12:10:00.000Z"),
    });

    expect(report.status).toBe("success");
    expect(
      row(db.prepare("SELECT * FROM availability WHERE id = ?").get("gpt-oss-120b__sambanova"))
        .collection_mode,
    ).toBe("live");
    expect(row(db.prepare("SELECT * FROM models WHERE id = ?").get("gpt-oss-120b"))).toMatchObject({
      context_window: 131072,
      max_output_tokens: 8192,
    });
    const changedFields = db
      .prepare("SELECT field_changed FROM change_history WHERE entity_type = 'model' AND entity_id = ?")
      .all("gpt-oss-120b")
      .map((change) => row(change).field_changed);
    expect(changedFields).toContain("context_window");
    expect(changedFields).toContain("max_output_tokens");
  });

  it("marks a previously free route unavailable when it disappears from the current catalog", async () => {
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    });

    const second = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch([LIVE_MODELS[0], LIVE_MODELS[2]]),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });
    expect(second.status).toBe("success");
    expect(second.freeRoutesRemoved).toBe(1);
    expect(
      row(getDb().prepare("SELECT * FROM availability WHERE id = ?").get("gemma-4-31B-it__sambanova")),
    ).toMatchObject({ is_active: 0, status: "unavailable" });
  });

  it("updates published limits in claim evidence, not in account-specific quota fields", async () => {
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    });

    const changedTable = FREE_TIER_MARKDOWN.replace(
      "> | **OpenAI** | `gpt-oss-120b` | 20 | 20 | 200000 |",
      "> | **OpenAI** | `gpt-oss-120b` | 25 | 30 | 210000 |",
    );
    const report = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(LIVE_MODELS, changedTable),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });

    expect(report.status).toBe("success");
    expect(
      row(getDb().prepare("SELECT * FROM availability WHERE id = ?").get("gpt-oss-120b__sambanova")),
    ).toMatchObject({
      free_quota_value: null,
      rate_limit_rpm: null,
      daily_limit: null,
      rate_limit_tpm: null,
    });
    const current = row(
      getDb().prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'free_plan_inclusion'",
      ).get("gpt-oss-120b__sambanova"),
    );
    expect(JSON.parse(String(current.value_json)).rateLimits).toEqual({
      rpm: 25,
      rpd: 30,
      tpd: 210000,
      tpdUnit: "tokens/day",
    });
    const history = row(
      getDb().prepare(
        "SELECT previous_value_json, new_value_json FROM availability_claim_evidence_history WHERE availability_id = ? AND claim_key = 'free_plan_inclusion' ORDER BY observed_at DESC LIMIT 1",
      ).get("gpt-oss-120b__sambanova"),
    );
    expect(JSON.parse(String(history.previous_value_json)).rateLimits.rpm).toBe(20);
    expect(JSON.parse(String(history.new_value_json)).rateLimits.rpm).toBe(25);
  });

  it("reactivates a route when it returns to the authenticated catalog", async () => {
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    });
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch([LIVE_MODELS[0], LIVE_MODELS[2]]),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });

    const returned = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:10:00.000Z"),
    });

    expect(returned.reactivatedFreeRoutes).toContain("gemma-4-31B-it__sambanova");
    expect(
      row(getDb().prepare("SELECT * FROM availability WHERE id = ?").get("gemma-4-31B-it__sambanova")),
    ).toMatchObject({ is_active: 1, status: "available" });
  });

  it("removes free status without claiming paid when the complete Free Tier table omits a model", async () => {
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    });
    const oneModelTable = FREE_TIER_MARKDOWN.replace(
      "> | **Google** | `gemma-4-31B-it` | 20 | 20 | 200000 |",
      "",
    );
    const report = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(LIVE_MODELS, oneModelTable),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });

    expect(report.freeRoutesRemoved).toBe(1);
    const change = row(
      getDb()
        .prepare("SELECT * FROM change_history WHERE entity_id = ? AND field_changed = 'removed' ORDER BY detected_at DESC LIMIT 1")
        .get("gemma-4-31B-it__sambanova"),
    );
    expect(change.notes).toContain("not classified as paid");
  });

  it("leaves existing routes untouched and records failure when live source parsing fails", async () => {
    await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(),
      now: new Date("2026-12-03T12:00:00.000Z"),
    });
    const before = row(
      getDb().prepare("SELECT COUNT(*) AS count FROM availability WHERE provider_id = ? AND is_active = 1")
        .get(SAMBANOVA_PROVIDER_ID),
    ).count;

    const report = await runSambaNovaCollector({
      apiKey: "local-test-key",
      fetchImpl: liveFetch(LIVE_MODELS, "# truncated source"),
      now: new Date("2026-12-03T12:05:00.000Z"),
    });
    expect(report.status).toBe("failed");
    expect(
      row(
        getDb().prepare("SELECT COUNT(*) AS count FROM availability WHERE provider_id = ? AND is_active = 1")
          .get(SAMBANOVA_PROVIDER_ID),
      ).count,
    ).toBe(before);
    expect(
      row(getDb().prepare("SELECT status FROM collector_runs WHERE collector = ? ORDER BY started_at DESC LIMIT 1")
        .get(SAMBANOVA_PROVIDER_ID)).status,
    ).toBe("failed");
  });
});
