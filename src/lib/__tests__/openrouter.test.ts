import { describe, it, expect, beforeEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelCard } from "@/components/ModelCard";
import { resetDb, getDb } from "../db";
import {
  classifyPricing,
  normalizeModel,
  parseCatalog,
  OPENROUTER_CLAIM_TTL_MS,
  OPENROUTER_PROVIDER_ID,
  type OpenRouterModel,
  type FetchLike,
} from "../collectors/openrouter";
import { runOpenRouterCollector } from "../collectors/run";
import { getModelViews } from "../queries";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mkModel(id: string, pricing: Record<string, string>, extra: Partial<OpenRouterModel> = {}): OpenRouterModel {
  return {
    id,
    name: id,
    canonical_slug: id,
    context_length: 8000,
    created: 1700000000,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    pricing,
    supported_parameters: ["tools"],
    ...extra,
  };
}

const FREE_PRICING = { prompt: "0", completion: "0", request: "0" };
const PAID_PRICING = { prompt: "0.00001", completion: "0.00002", request: "0" };

describe("OpenRouter catalog parser", () => {
  it("narrows unknown model fields while retaining valid catalog values", () => {
    expect(parseCatalog({
      data: [{
        id: "author/model",
        name: "Example model",
        context_length: 8192,
        created: "not-a-number",
        architecture: {
          input_modalities: ["text", 7],
          output_modalities: ["text"],
        },
        pricing: { prompt: "0", completion: 0 },
      }],
    })).toEqual([{
      id: "author/model",
      name: "Example model",
      canonical_slug: undefined,
      context_length: 8192,
      created: undefined,
      description: undefined,
      architecture: {
        input_modalities: ["text"],
        output_modalities: ["text"],
        modality: undefined,
        instruct_type: undefined,
        tokenizer: undefined,
      },
      pricing: { prompt: "0", completion: 0 },
      top_provider: undefined,
      per_request_limits: undefined,
      supported_parameters: undefined,
      supported_voices: undefined,
      reasoning: undefined,
      links: undefined,
      expiration_date: undefined,
      knowledge_cutoff: undefined,
    }]);
  });

  it("preserves malformed pricing so it is classified unknown instead of silently dropped", () => {
    const [model] = parseCatalog({
      data: [{
        id: "author/model",
        name: "Example model",
        pricing: { prompt: { per_token: 0 }, completion: "0" },
      }],
    });
    expect(model.pricing).toMatchObject({ prompt: { per_token: 0 }, completion: "0" });
    expect(classifyPricing(model.pricing).pricingClass).toBe("unknown");
  });
});

function catalogFetch(catalog: OpenRouterModel[]): FetchLike {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data: catalog }),
    text: async () => "",
  });
}

function throwingFetch(err: Error): FetchLike {
  return async () => {
    throw err;
  };
}

function malformedEntryFetch(model: OpenRouterModel): FetchLike {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data: [model, null] }),
    text: async () => "",
  });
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

function providerCount() {
  const db = getDb();
  return countValue(db.prepare("SELECT COUNT(*) AS c FROM providers WHERE id = ?").get(OPENROUTER_PROVIDER_ID));
}
function availCount() {
  const db = getDb();
  return countValue(db.prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ?").get(OPENROUTER_PROVIDER_ID));
}
function activeAvailCount() {
  const db = getDb();
  return countValue(db.prepare("SELECT COUNT(*) AS c FROM availability WHERE provider_id = ? AND is_active = 1").get(OPENROUTER_PROVIDER_ID));
}
function changeCountFor(entityId: string) {
  const db = getDb();
  return countValue(db.prepare("SELECT COUNT(*) AS c FROM change_history WHERE entity_id = ?").get(entityId));
}

function countValue(row: Record<string, unknown> | undefined): number {
  const value = row?.c;
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : 0;
}

function requiredRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new Error("Expected a database row");
  return row;
}

// ---------------------------------------------------------------------------
// Free / paid detection (the core "don't trust free blindly" rule)
// ---------------------------------------------------------------------------

describe("classifyPricing — free model detection", () => {
  it("classifies all-zero pricing as zero_cost_inference (free)", () => {
    const c = classifyPricing({ prompt: "0", completion: "0", request: "0" });
    expect(c.isFree).toBe(true);
    expect(c.pricingClass).toBe("zero_cost_inference");
    expect(c.accessType).toBe("free_through_aggregator");
  });

  it("classifies a non-zero price as paid (never labels paid as free)", () => {
    const c = classifyPricing(PAID_PRICING);
    expect(c.isFree).toBe(false);
    expect(c.pricingClass).toBe("paid");
  });

  it("retains the existing rule for an absent optional price dimension", () => {
    const c = classifyPricing({ prompt: "0", completion: "0" });
    expect(c.isFree).toBe(true);
  });

  it("keeps incomplete or unknown pricing fields unknown, not paid", () => {
    expect(classifyPricing({ prompt: "0.00001" }).pricingClass).toBe("unknown");
    expect(
      classifyPricing({ prompt: "0", completion: "0", future_billable_field: "0.1" })
        .pricingClass,
    ).toBe("unknown");
  });

  it("checks conditional pricing overrides instead of dropping them", () => {
    const classification = classifyPricing({
      prompt: "0",
      completion: "0",
      overrides: [{ prompt: "0.00001", min_prompt_tokens: 1000 }],
    });
    expect(classification.pricingClass).toBe("paid");
    expect(classification.isFree).toBe(false);
    expect(
      classifyPricing({
        prompt: "0",
        completion: "0",
        overrides: [{ min_prompt_tokens: 1000 }],
      }).pricingClass,
    ).toBe("unknown");
  });

  it("flags paid when only request is non-zero", () => {
    const c = classifyPricing({ prompt: "0", completion: "0", request: "0.001" });
    expect(c.isFree).toBe(false);
  });

  it("does not trust the model name — a ':free' suffix with paid pricing is NOT free", () => {
    const c = classifyPricing({ prompt: "0.1", completion: "0.2", request: "0" });
    expect(c.isFree).toBe(false);
  });

  it("returns unknown (not free) when pricing is missing", () => {
    const c = classifyPricing(undefined);
    expect(c.isFree).toBe(false);
    expect(c.pricingClass).toBe("unknown");
  });

  it("normalizeModel only builds a free availability for free pricing", () => {
    const free = normalizeModel(mkModel("a/b:free", FREE_PRICING));
    expect(free.isFree).toBe(true);
    expect(free.availability).not.toBeNull();
    const paid = normalizeModel(mkModel("a/b", PAID_PRICING));
    expect(paid.isFree).toBe(false);
    expect(paid.availability).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Collector runs
// ---------------------------------------------------------------------------

describe("runOpenRouterCollector", () => {
  beforeEach(() => {
    resetDb();
  });

  it("successful API response imports free models, provider, source", async () => {
    const report = await runOpenRouterCollector({
      fetchImpl: catalogFetch([
        mkModel("meta-llama/llama-3.1-8b:free", FREE_PRICING),
        mkModel("openai/gpt-4o", PAID_PRICING),
      ]),
    });
    expect(report.status).toBe("success");
    expect(report.modelsDiscovered).toBe(2);
    expect(report.freeModels).toBe(1);
    expect(availCount()).toBe(1);
    expect(activeAvailCount()).toBe(1);
    expect(providerCount()).toBe(1);
    // provenance: live_collector, not production
    const db = getDb();
    const a = requiredRow(db.prepare("SELECT * FROM availability WHERE id = ?").get("openrouter__meta-llama/llama-3.1-8b:free__openrouter"));
    expect(a.data_origin).toBe("live_collector");
    expect(a.verification_confidence).toBe("likely");
    expect(a.status).toBe("available");
    // paid model is NOT imported as a free route
    const paidAvail = db.prepare("SELECT COUNT(*) AS c FROM availability WHERE model_id = 'openrouter__openai/gpt-4o'").get();
    expect(countValue(paidAvail)).toBe(0);
    const withheldEvidence = db.prepare(
      `SELECT claim_key, value_json
         FROM availability_claim_evidence
        WHERE availability_id = 'openrouter__openai/gpt-4o__openrouter'
        ORDER BY claim_key`,
    ).all() as { claim_key: string; value_json: string }[];
    expect(withheldEvidence.map(({ claim_key }) => claim_key)).toEqual(["catalog_listing", "pricing"]);
    expect(JSON.parse(withheldEvidence[1].value_json)).toMatchObject({
      exactModelId: "openai/gpt-4o",
      classification: "paid",
    });
    const savedSummary = db.prepare(
      "SELECT summary FROM collector_runs WHERE collector = 'openrouter' ORDER BY started_at DESC LIMIT 1",
    ).get() as { summary: string };
    expect(JSON.parse(savedSummary.summary).evidenceExpectations).toEqual({
      exactModelIds: ["meta-llama/llama-3.1-8b:free", "openai/gpt-4o"],
      claimKeys: ["catalog_listing", "pricing"],
    });
    // source de-duplicated
    const src = db.prepare("SELECT COUNT(*) AS c FROM sources WHERE url = 'https://openrouter.ai/api/v1/models'").get();
    expect(countValue(src)).toBe(1);
  });

  it("persists exact-ID catalog/pricing observations and serves their freshness to the model view", async () => {
    const observedAt = new Date(Date.now() - 60_000);
    const modelId = "openrouter__meta-llama/llama-3.1-8b:free";
    const report = await runOpenRouterCollector({
      now: observedAt,
      fetchImpl: catalogFetch([mkModel("meta-llama/llama-3.1-8b:free", FREE_PRICING)]),
    });
    expect(report.status).toBe("success");

    const view = getModelViews().find((entry) => entry.id === modelId);
    expect(view).toBeDefined();
    const route = view!.routes.find((entry) => entry.availability.providerId === OPENROUTER_PROVIDER_ID);
    expect(route?.freshness).toBe("likely");
    expect(route?.claimEvidence.map((entry) => entry.claimKey).sort()).toEqual([
      "catalog_listing",
      "pricing",
    ]);
    expect(route?.claimEvidence.every((entry) => entry.freshness === "current")).toBe(true);
    expect(route?.claimEvidence.every((entry) => entry.sourceUrl === "https://openrouter.ai/api/v1/models")).toBe(true);
    expect(
      Date.parse(route!.claimEvidence[0].expiresAt) - Date.parse(route!.claimEvidence[0].observedAt),
    ).toBe(OPENROUTER_CLAIM_TTL_MS);
    expect(route?.claimEvidence.every((entry) => {
      const value = entry.value as { exactModelId?: string };
      return value.exactModelId === "meta-llama/llama-3.1-8b:free";
    })).toBe(true);
    expect(
      renderToStaticMarkup(createElement(ModelCard, { m: view! })),
    ).toContain("Listed");
  });

  it("marks incomplete pricing unknown without calling the route paid or unavailable", async () => {
    const id = "openrouter__meta-llama/llama-3.1-8b:free__openrouter";
    await runOpenRouterCollector({
      fetchImpl: catalogFetch([mkModel("meta-llama/llama-3.1-8b:free", FREE_PRICING)]),
    });
    const report = await runOpenRouterCollector({
      fetchImpl: catalogFetch([
        mkModel("meta-llama/llama-3.1-8b:free", { prompt: "0" }),
      ]),
    });
    expect(report.freeRoutesRemoved).toBe(1);

    const db = getDb();
    const route = requiredRow(db.prepare("SELECT * FROM availability WHERE id = ?").get(id));
    expect(route.status).toBe("unknown");
    expect(route.is_active).toBe(0);
    expect(route.verification_notes).toMatch(/withheld as unknown/);
    expect(route.verification_notes).toMatch(/not classified as paid or unavailable/);
    const evidence = requiredRow(
      db.prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
      ).get(id),
    );
    expect(JSON.parse(String(evidence.value_json))).toMatchObject({
      classification: "unknown",
      exactModelId: "meta-llama/llama-3.1-8b:free",
    });
  });

  it("expires evidence and does not renew it after a failed refresh", async () => {
    const availabilityId = "openrouter__meta-llama/llama-3.1-8b:free__openrouter";
    const observedAt = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await runOpenRouterCollector({
      now: observedAt,
      fetchImpl: catalogFetch([mkModel("meta-llama/llama-3.1-8b:free", FREE_PRICING)]),
    });
    const db = getDb();
    const before = requiredRow(
      db.prepare(
        "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
      ).get(availabilityId),
    ).observed_at;
    const expiredView = getModelViews().find(
      (entry) => entry.id === "openrouter__meta-llama/llama-3.1-8b:free",
    );
    expect(expiredView).toBeDefined();
    expect(expiredView?.bestFreshness).toBe("stale");
    expect(renderToStaticMarkup(createElement(ModelCard, { m: expiredView! }))).toContain("Last listed");

    const failure = await runOpenRouterCollector({
      now: new Date(),
      fetchImpl: throwingFetch(new Error("mock refresh failure")),
    });
    expect(failure.status).toBe("failed");
    const after = requiredRow(
      db.prepare(
        "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
      ).get(availabilityId),
    ).observed_at;
    expect(after).toBe(before);
  });

  it("treats provider model-ID changes as unlisted-old and listed-new, without fuzzy carryover", async () => {
    await runOpenRouterCollector({
      fetchImpl: catalogFetch([mkModel("author/model-v1", FREE_PRICING)]),
    });
    await runOpenRouterCollector({
      fetchImpl: catalogFetch([mkModel("author/model-v2", FREE_PRICING)]),
    });

    const db = getDb();
    const oldEvidence = requiredRow(
      db.prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
      ).get("openrouter__author/model-v1__openrouter"),
    );
    expect(JSON.parse(String(oldEvidence.value_json))).toEqual({
      exactModelId: "author/model-v1",
      listed: false,
    });
    const newEvidence = requiredRow(
      db.prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
      ).get("openrouter__author/model-v2__openrouter"),
    );
    expect(JSON.parse(String(newEvidence.value_json))).toEqual({
      exactModelId: "author/model-v2",
      listed: true,
    });
  });

  it("does not interpret an empty catalog as negative evidence for existing routes", async () => {
    await runOpenRouterCollector({
      fetchImpl: catalogFetch([mkModel("author/model", FREE_PRICING)]),
    });
    const report = await runOpenRouterCollector({ fetchImpl: catalogFetch([]) });
    expect(report.status).toBe("failed");
    expect(activeAvailCount()).toBe(1);
    expect(report.freeRoutesRemoved).toBe(0);
  });

  it("does not renew evidence or invent availability/payment claims after failed, empty, or malformed refreshes", async () => {
    const externalId = "meta-llama/llama-3.1-8b:free";
    const model = mkModel(externalId, FREE_PRICING);
    const availabilityId = `openrouter__${externalId}__openrouter`;
    const failedRefreshes: Array<{
      name: string;
      fetchImpl: (model: OpenRouterModel) => FetchLike;
      status: "failed" | "partial";
    }> = [
      {
        name: "network failure",
        fetchImpl: () => throwingFetch(new Error("mock refresh failure")),
        status: "failed",
      },
      {
        name: "empty catalog",
        fetchImpl: () => catalogFetch([]),
        status: "failed",
      },
      {
        name: "malformed payload",
        fetchImpl: () => async () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ foo: [] }),
          text: async () => "",
        }),
        status: "failed",
      },
      {
        name: "malformed catalog entry",
        fetchImpl: (validModel) => malformedEntryFetch(validModel),
        status: "partial",
      },
    ];

    for (const scenario of failedRefreshes) {
      resetDb();
      const firstObservedAt = new Date(Date.now() - 60_000);
      await runOpenRouterCollector({
        now: firstObservedAt,
        fetchImpl: catalogFetch([model]),
      });
      const db = getDb();
      const beforeListing = requiredRow(
        db.prepare(
          "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
        ).get(availabilityId),
      ).observed_at;
      const beforePricing = requiredRow(
        db.prepare(
          "SELECT observed_at, value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
        ).get(availabilityId),
      );
      const beforeRoute = requiredRow(
        db.prepare(
          "SELECT status, is_active, payment_requirement_known, requires_payment_method FROM availability WHERE id = ?",
        ).get(availabilityId),
      );

      const report = await runOpenRouterCollector({
        now: new Date(Date.now() + 60_000),
        fetchImpl: scenario.fetchImpl(model),
      });
      expect(report.status, scenario.name).toBe(scenario.status);

      const afterListing = requiredRow(
        db.prepare(
          "SELECT observed_at FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
        ).get(availabilityId),
      ).observed_at;
      const afterPricing = requiredRow(
        db.prepare(
          "SELECT observed_at, value_json FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'pricing'",
        ).get(availabilityId),
      );
      const afterRoute = requiredRow(
        db.prepare(
          "SELECT status, is_active, payment_requirement_known, requires_payment_method FROM availability WHERE id = ?",
        ).get(availabilityId),
      );
      expect(afterListing, scenario.name).toBe(beforeListing);
      expect(afterPricing.observed_at, scenario.name).toBe(beforePricing.observed_at);
      expect(afterPricing.value_json, scenario.name).toBe(beforePricing.value_json);
      expect(afterRoute, scenario.name).toEqual(beforeRoute);
      expect(afterRoute.status, scenario.name).toBe("available");
      expect(afterRoute.is_active, scenario.name).toBe(1);
      expect(afterRoute.payment_requirement_known, scenario.name).toBe(0);
      expect(afterRoute.requires_payment_method, scenario.name).toBe(0);
      expect(JSON.parse(String(afterPricing.value_json))).toMatchObject({
        classification: "zero_cost_inference",
        exactModelId: externalId,
      });
    }
  });

  it("malformed API response (missing data) fails without writing data", async () => {
    const bad: FetchLike = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ foo: [] }), text: async () => "" });
    const report = await runOpenRouterCollector({ fetchImpl: bad });
    expect(report.status).toBe("failed");
    expect(report.errorMessage).toMatch(/data/);
    expect(availCount()).toBe(0);
    expect(providerCount()).toBe(0);
  });

  it("empty catalog succeeds with no free models and writes nothing", async () => {
    const report = await runOpenRouterCollector({ fetchImpl: catalogFetch([]) });
    expect(report.status).toBe("success");
    expect(report.modelsDiscovered).toBe(0);
    expect(report.freeModels).toBe(0);
    expect(availCount()).toBe(0);
  });

  it("network error is recorded as failed and writes nothing", async () => {
    const report = await runOpenRouterCollector({ fetchImpl: throwingFetch(new Error("network down")) });
    expect(report.status).toBe("failed");
    expect(report.errorMessage).toMatch(/network down/);
    expect(availCount()).toBe(0);
    expect(providerCount()).toBe(0);
  });

  it("timeout (aborted fetch) is recorded as failed and writes nothing", async () => {
    const report = await runOpenRouterCollector({ fetchImpl: abortingFetch(), timeoutMs: 30, maxRetries: 0 });
    expect(report.status).toBe("failed");
    expect(availCount()).toBe(0);
  });

  it("is idempotent across repeated runs (no duplicates)", async () => {
    const fetch1 = catalogFetch([mkModel("meta-llama/llama-3.1-8b:free", FREE_PRICING, { context_length: 8000 })]);
    const r1 = await runOpenRouterCollector({ fetchImpl: fetch1 });
    expect(r1.newFreeRoutes.length).toBe(1);
    const r2 = await runOpenRouterCollector({ fetchImpl: fetch1 });
    expect(r2.newFreeRoutes.length).toBe(0);
    expect(r2.existingModels).toBe(1);
    expect(availCount()).toBe(1); // no duplicate availability
    expect(providerCount()).toBe(1); // no duplicate provider
    // no spurious change history on the second run
    expect(changeCountFor("openrouter__meta-llama/llama-3.1-8b:free__openrouter")).toBe(1); // only the initial 'added'
  });

  it("model becoming free creates a new free route", async () => {
    await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", PAID_PRICING)]) });
    expect(availCount()).toBe(0);
    const r2 = await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", FREE_PRICING)]) });
    expect(r2.newFreeRoutes.length).toBe(1);
    expect(activeAvailCount()).toBe(1);
    expect(changeCountFor("openrouter__a/b__openrouter")).toBeGreaterThanOrEqual(1);
  });

  it("positive published pricing removes the free route without claiming inference is unavailable", async () => {
    await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", FREE_PRICING)]) });
    expect(activeAvailCount()).toBe(1);
    const r2 = await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", PAID_PRICING)]) });
    expect(r2.removedFreeRoutes.length).toBe(1);
    expect(activeAvailCount()).toBe(0);
    // Row remains for audit, but source pricing alone does not establish that
    // inference is unavailable or that this user's account is billed.
    const db = getDb();
    const a = requiredRow(db.prepare("SELECT * FROM availability WHERE id = 'openrouter__a/b__openrouter'").get());
    expect(a.is_active).toBe(0);
    expect(a.status).toBe("unknown");
    expect(a.data_origin).toBe("live_collector");
    expect(a.verification_notes).toMatch(/does not establish account billing or access/);
  });

  it("model disappearing from the catalog is marked removed", async () => {
    await runOpenRouterCollector({
      fetchImpl: catalogFetch([
        mkModel("a/b", FREE_PRICING),
        mkModel("author/other", PAID_PRICING),
      ]),
    });
    const r2 = await runOpenRouterCollector({
      fetchImpl: catalogFetch([mkModel("author/other", PAID_PRICING)]),
    });
    expect(r2.removedFreeRoutes.length).toBe(1);
    expect(activeAvailCount()).toBe(0);
    const evidence = requiredRow(
      getDb().prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = 'openrouter__a/b__openrouter' AND claim_key = 'catalog_listing'",
      ).get(),
    );
    expect(JSON.parse(String(evidence.value_json))).toEqual({ exactModelId: "a/b", listed: false });
    const pricing = requiredRow(
      getDb().prepare(
        "SELECT value_json FROM availability_claim_evidence WHERE availability_id = 'openrouter__a/b__openrouter' AND claim_key = 'pricing'",
      ).get(),
    );
    expect(JSON.parse(String(pricing.value_json))).toMatchObject({
      exactModelId: "a/b",
      classification: "unknown",
      reportedPrices: null,
    });
  });

  it("changed context limit is recorded as a model change", async () => {
    await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", FREE_PRICING, { context_length: 8000 })]) });
    const r2 = await runOpenRouterCollector({ fetchImpl: catalogFetch([mkModel("a/b", FREE_PRICING, { context_length: 16000 })]) });
    expect(r2.changedModels.length).toBe(1);
    expect(r2.changedModels[0].id).toBe("openrouter__a/b");
    expect(changeCountFor("openrouter__a/b")).toBeGreaterThanOrEqual(1);
  });

  it("dry run fetches and reports but writes nothing", async () => {
    const r = await runOpenRouterCollector({ dryRun: true, fetchImpl: catalogFetch([mkModel("a/b", FREE_PRICING)]) });
    expect(r.dryRun).toBe(true);
    expect(r.freeModels).toBe(1);
    expect(r.newFreeRoutes.length).toBe(1); // reported as would-be
    expect(availCount()).toBe(0); // nothing actually written
    expect(providerCount()).toBe(0);
  });

  it("failed collection does not corrupt pre-existing data", async () => {
    // seed some unrelated data first
    const { seedDatabase } = await import("../seed");
    await seedDatabase();
    const beforeTotal = countValue(getDb().prepare("SELECT COUNT(*) AS c FROM availability").get());
    const beforeOpenrouter = availCount();
    expect(beforeTotal).toBeGreaterThan(0);
    const report = await runOpenRouterCollector({ fetchImpl: throwingFetch(new Error("boom")) });
    expect(report.status).toBe("failed");
    const afterTotal = countValue(getDb().prepare("SELECT COUNT(*) AS c FROM availability").get());
    expect(afterTotal).toBe(beforeTotal); // untouched
    expect(availCount()).toBe(beforeOpenrouter); // no openrouter rows sneaked in/out
  });
});
