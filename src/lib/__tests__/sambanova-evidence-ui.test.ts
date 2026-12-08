import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/collectors/openrouter";
import {
  SAMBANOVA_CLAIM_TTL_MS,
  SAMBANOVA_MODELS_API_URL,
  SAMBANOVA_MODELS_DOC_URL,
  SAMBANOVA_RATE_LIMITS_URL,
} from "@/lib/collectors/sambanova";
import { runSambaNovaCollector } from "@/lib/collectors/run";
import { getDb, resetDb } from "@/lib/db";
import { getModelView } from "@/lib/queries";
import ModelsPage from "@/app/(app)/models/page";
import ModelPage from "@/app/(app)/models/[...id]/page";
import { GET as getSambaNovaFreeModels } from "@/app/api/providers/[id]/free-models/route";

const navigationMock = vi.hoisted(() => ({ push: vi.fn(), search: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigationMock.push }),
  usePathname: () => "/models",
  useSearchParams: () => new URLSearchParams(navigationMock.search),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const MODEL_IDS = ["gpt-oss-120b", "gemma-4-31B-it"];
const FREE_TIER_MARKDOWN = `
# SambaNova model rate limits
> [tab] Free Tier
> | **Developer** | **Model ID** | **RPM** | **RPD** | **TPD** |
> | :- | :- | :- | :- | :- |
> | **OpenAI** | \`gpt-oss-120b\` | 20 | 20 | 200000 |
> | **Google** | \`gemma-4-31B-it\` | 20 | 20 | 200000 |
***
## Rate limit response headers
`;
const MODELS_MARKDOWN = `
# SambaCloud models overview and specifications
All SambaCloud models are **Preview** models: they are intended for evaluation
purposes and developer experimentation only, and should not be used in production
environments. These models have limited capacity and may be removed at short notice.
| **Developer** | **Model ID** | **Context length** |
| :- | :- | :- |
| **OpenAI** | \`gpt-oss-120b\` | 128k tokens |
| **Google** | \`gemma-4-31B-it\` | 128k tokens |
`;

function sambaNovaFetch(
  modelsMarkdown = MODELS_MARKDOWN,
  catalogIds: readonly string[] = MODEL_IDS,
): FetchLike {
  return vi.fn(async (url: string) => {
    if (url === SAMBANOVA_MODELS_API_URL) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          data: catalogIds.map((id) => ({
            id,
            // Deliberately private-looking upstream metadata must not leak into
            // public claim values or account-specific display fields.
            owned_by: "private-account-label",
            context_length: 128000,
          })),
        }),
        text: async (): Promise<string> => "",
      };
    }
    if (url === SAMBANOVA_RATE_LIMITS_URL || url === SAMBANOVA_MODELS_DOC_URL) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => null,
        text: async (): Promise<string> =>
          url === SAMBANOVA_RATE_LIMITS_URL ? FREE_TIER_MARKDOWN : modelsMarkdown,
      };
    }
    throw new Error(`Unexpected mocked URL: ${url}`);
  }) as unknown as FetchLike;
}

async function renderModelsPage(): Promise<string> {
  return renderToStaticMarkup(
    await ModelsPage({ searchParams: Promise.resolve({}) }),
  );
}

async function renderModelDetail(modelId: string): Promise<string> {
  return renderToStaticMarkup(
    await ModelPage({ params: Promise.resolve({ id: [modelId] }) }),
  );
}

function evidenceSnapshot(availabilityId: string) {
  return getDb()
    .prepare(
      `SELECT claim_key, value_json, observed_at, freshness_ttl_ms
         FROM availability_claim_evidence
        WHERE availability_id = ?
        ORDER BY claim_key`,
    )
    .all(availabilityId);
}

beforeEach(() => {
  navigationMock.push.mockReset();
  navigationMock.search = "";
  resetDb();
});

describe("SambaNova evidence in /models and model detail pages", () => {
  it("records six exact-ID observations for a published Free Tier model withheld from the account catalog", async () => {
    const listedId = "gpt-oss-120b";
    const withheldId = "gemma-4-31B-it";
    const report = await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(MODELS_MARKDOWN, [listedId]),
    });
    expect(report.status).toBe("success");
    expect(report.evidenceExpectations?.exactModelIds).toEqual([withheldId, listedId].sort());

    const db = getDb();
    expect(db.prepare("SELECT COUNT(*) AS count FROM availability WHERE id = ?")
      .get(`${withheldId}__sambanova`)).toMatchObject({ count: 0 });
    const evidence = db.prepare(
      `SELECT claim_key, value_json
         FROM availability_claim_evidence
        WHERE availability_id = ?
        ORDER BY claim_key`,
    ).all(`${withheldId}__sambanova`) as { claim_key: string; value_json: string }[];
    expect(evidence.map(({ claim_key }) => claim_key).sort()).toEqual([
      "account_eligibility",
      "capacity_restriction",
      "catalog_listing",
      "free_plan_inclusion",
      "preview_restriction",
      "pricing",
    ].sort());
    expect(JSON.parse(evidence.find(({ claim_key }) => claim_key === "catalog_listing")!.value_json))
      .toMatchObject({ exactModelId: withheldId, listed: false });
    expect(JSON.parse(evidence.find(({ claim_key }) => claim_key === "free_plan_inclusion")!.value_json))
      .toMatchObject({ exactModelId: withheldId, included: true });
  });

  it("shows exact IDs and separate current claims without treating published limits as account quotas", async () => {
    const report = await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(),
    });
    expect(report.status).toBe("success");

    for (const modelId of MODEL_IDS) {
      getDb()
        .prepare(
          `INSERT INTO change_history
            (id, entity_type, entity_id, field_changed, new_value, change_source, detected_at, notes)
           VALUES (?, 'availability', ?, 'added', 'free_tier', 'collector:sambanova', ?, ?)`,
        )
        .run(
          `historical-${modelId}`,
          `${modelId}__sambanova`,
          "2026-12-07T10:15:00.000Z",
          `Historical audit fixture for ${modelId}: prior Free Tier eligibility/payment wording.`,
        );
    }

    const listing = await renderModelsPage();
    for (const modelId of MODEL_IDS) {
      expect(listing).toContain(`href="/models/${modelId}"`);
      expect(listing).toContain("account-scoped catalog listed");
      expect(listing).toContain("published Free Tier limits (not account-specific) · current");
      expect(listing).toContain("account eligibility unknown");
      expect(listing).toContain("all required observations current");

      const route = getModelView(modelId)?.routes.find(
        (candidate) => candidate.availability.providerId === "sambanova",
      );
      expect(route?.freshness).toBe("likely");
      expect(route?.claimEvidence).toHaveLength(6);
      expect(route?.claimEvidence.every((claim) => claim.freshness === "current")).toBe(true);

      const detail = await renderModelDetail(modelId);
      expect(detail).toContain("Account-scoped catalog listing · current");
      expect(detail).toContain("Published Free Tier inclusion and limits · current");
      expect(detail).toContain("Preview / evaluation restriction · current");
      expect(detail).toContain("Capacity / removal notice · current");
      expect(detail).toContain("Configured-account Free Tier eligibility · current");
      expect(detail).toContain("Unknown (checked): the catalog does not expose account tier or linked-payment status.");
      expect(detail).toContain("Per-token pricing · current");
      expect(detail).toContain("Per-token pricing remains unknown in the checked limits source; limits are not prices.");
      expect(detail).toContain(
        "Published Free Tier limits (not account-specific): 20 RPM · 20 RPD · 200,000 TPD (tokens/day)",
      );
      expect(detail).toContain("Preview; for evaluation/developer experimentation only; not for production.");
      expect(detail).toContain("Limited capacity; may be removed at short notice.");
      expect(detail).toContain(
        `published Free Tier lists ${modelId} with limits of 20 RPM, 20 RPD, and 200,000 tokens/day.`,
      );
      expect(detail).toContain(
        "These are published plan limits, not a quota confirmed for this configured account.",
      );
      expect(detail).toContain(
        "This published information does not establish configured-account eligibility, payment status, or actual quota; per-token pricing and successful inference have not been confirmed.",
      );
      expect(detail).not.toContain("Free inference pricing; usage limits (rate / request / token caps) are");
      expect(detail).not.toContain(
        "Provider-specific usage limits (rate / request / token caps) were not specified by the source",
      );
      expect(detail).not.toContain(
        "Direct provider free tier (e.g. Google AI Studio / Gemini API)",
      );
      const sambaNovaRouteRow = detail.match(
        /<tr>[\s\S]*?href="\/providers\/sambanova"[\s\S]*?<\/tr>/,
      )?.[0];
      expect(sambaNovaRouteRow).toContain(
        '<td class="num text-[12.5px] whitespace-nowrap">Unknown</td>',
      );
      expect(sambaNovaRouteRow).not.toContain(">Paid</td>");
      expect(detail).toContain("Historical free-access audit");
      expect(detail).toContain(
        "Dated prior changes and notes are preserved for audit purposes; they are historical records",
      );
      expect(detail).toContain(`Historical · recorded Dec 7, 2026, 10:15 AM UTC`);
      expect(detail).toContain(
        `Historical audit fixture for ${modelId}: prior Free Tier eligibility/payment wording.`,
      );
      expect(detail).toContain("Account-specific quota unknown");
      expect(detail).toContain("successful inference are not established");
      expect(detail).not.toContain("private-account-label");
      expect(detail).not.toContain("test-secret-key");
      expect(detail).not.toContain("No card required");
    }

    const apiResponse = await getSambaNovaFreeModels(
      new Request("http://localhost/api/providers/sambanova/free-models"),
      { params: Promise.resolve({ id: "sambanova" }) },
    );
    expect(apiResponse.status).toBe(200);
    const apiPayload = await apiResponse.json();
    expect(apiPayload.freeModels).toHaveLength(2);
    for (const route of apiPayload.freeModels) {
      expect(route).toMatchObject({
        freeQuotaValue: null,
        freeQuotaUnit: null,
        freeQuotaPeriod: null,
        dailyLimit: null,
        rateLimitRpm: null,
        requiresPaymentMethod: null,
        paymentRequirementKnown: false,
      });
    }
  });

  it("marks expired evidence stale on both /models and the detail page", async () => {
    const observedAt = new Date(Date.now() - SAMBANOVA_CLAIM_TTL_MS - 60_000);
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      now: observedAt,
      fetchImpl: sambaNovaFetch(),
    });

    const listing = await renderModelsPage();
    expect(listing).toContain("evidence stale or incomplete");
    expect(listing).toContain("Stale");
    for (const modelId of MODEL_IDS) {
      const detail = await renderModelDetail(modelId);
      expect(detail).toContain("Account-scoped catalog listing · expired");
      expect(detail).toContain("Published Free Tier inclusion and limits · expired");
      expect(detail).toContain("Configured-account Free Tier eligibility · expired");
      expect(detail).toContain(
        "The published Free Tier observation is expired; current plan inclusion and limits are not confirmed.",
      );
      expect(detail).not.toContain(`published Free Tier lists ${modelId} with limits of`);
      expect(detail).not.toContain("Free inference pricing; usage limits (rate / request / token caps) are");
      expect(
        getModelView(modelId)?.routes.find(
          (candidate) => candidate.availability.providerId === "sambanova",
        )?.freshness,
      ).toBe("stale");
    }
  });

  it("does not present missing Free Tier evidence as a current limit or generic unlimited/unknown-source claim", async () => {
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(),
    });
    for (const modelId of MODEL_IDS) {
      getDb()
        .prepare(
          "DELETE FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'free_plan_inclusion'",
        )
        .run(`${modelId}__sambanova`);
    }

    const listing = await renderModelsPage();
    expect(listing).toContain("evidence stale or incomplete");
    expect(listing).not.toContain("all required observations current");
    for (const modelId of MODEL_IDS) {
      const detail = await renderModelDetail(modelId);
      expect(detail).toContain("Published Free Tier inclusion and limits · not evaluated");
      expect(detail).toContain(
        "No published Free Tier observation is available; plan inclusion and limits have not been evaluated.",
      );
      expect(detail).not.toContain(`published Free Tier lists ${modelId} with limits of`);
      expect(detail).not.toContain("Free inference pricing; usage limits (rate / request / token caps) are");
      expect(
        getModelView(modelId)?.routes.find(
          (candidate) => candidate.availability.providerId === "sambanova",
        )?.freshness,
      ).toBe("stale");
    }
  });

  it("renders a missing claim as not evaluated and refuses to call the route fresh", async () => {
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(),
    });
    for (const modelId of MODEL_IDS) {
      getDb()
        .prepare(
          "DELETE FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'capacity_restriction'",
        )
        .run(`${modelId}__sambanova`);
      expect(
        getModelView(modelId)?.routes.find(
          (candidate) => candidate.availability.providerId === "sambanova",
        )?.freshness,
      ).toBe("stale");
    }
    const listing = await renderModelsPage();
    expect(listing).toContain("evidence stale or incomplete");
    for (const modelId of MODEL_IDS) {
      const detail = await renderModelDetail(modelId);
      expect(detail).toContain("Capacity / removal notice · not evaluated");
      expect(detail).toContain("No observation is available; this claim is not treated as confirmed.");
      expect(detail).toContain("Account-scoped catalog listing · current");
    }
  });

  it("keeps a checked-unknown restriction distinct from a missing, unevaluated claim", async () => {
    const docsWithoutCapacityStatement = MODELS_MARKDOWN.replace(
      "These models have limited capacity and may be removed at short notice.",
      "",
    );
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(docsWithoutCapacityStatement),
    });

    const route = getModelView("gpt-oss-120b")?.routes.find(
      (candidate) => candidate.availability.providerId === "sambanova",
    );
    const capacityClaim = route?.claimEvidence.find(
      (claim) => claim.claimKey === "capacity_restriction",
    );
    expect(capacityClaim).toMatchObject({
      freshness: "current",
      value: { status: "unknown", limitedCapacity: null, mayBeRemovedAtShortNotice: null },
    });
    expect(route?.freshness).toBe("likely");

    const detail = await renderModelDetail("gpt-oss-120b");
    expect(detail).toContain("Capacity / removal notice · current");
    expect(detail).toContain("Unknown: the checked source did not establish this restriction");
    expect(detail).not.toContain("Capacity / removal notice · not evaluated");
  });

  it("does not extend old evidence when a refresh fails", async () => {
    const observedAt = new Date(Date.now() - SAMBANOVA_CLAIM_TTL_MS - 60_000);
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      now: observedAt,
      fetchImpl: sambaNovaFetch(),
    });
    const before = Object.fromEntries(
      MODEL_IDS.map((modelId) => [
        modelId,
        evidenceSnapshot(`${modelId}__sambanova`),
      ]),
    );
    const failed = await runSambaNovaCollector({
      apiKey: "test-secret-key",
      maxRetries: 0,
      fetchImpl: vi.fn().mockRejectedValue(new Error("mocked source failure")) as unknown as FetchLike,
    });

    expect(failed.status).toBe("failed");
    for (const modelId of MODEL_IDS) {
      expect(evidenceSnapshot(`${modelId}__sambanova`)).toEqual(before[modelId]);
      expect(
        getModelView(modelId)?.routes.find(
          (candidate) => candidate.availability.providerId === "sambanova",
        )?.freshness,
      ).toBe("stale");
    }
    const listing = await renderModelsPage();
    expect(listing).toContain("evidence stale or incomplete");
    for (const modelId of MODEL_IDS) {
      const detail = await renderModelDetail(modelId);
      expect(detail).toContain("Account-scoped catalog listing · expired");
      expect(detail).toContain("Capacity / removal notice · expired");
    }
  });

  it("preserves human verification and audit history while refreshing automated claims", async () => {
    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(),
    });
    const db = getDb();
    db.prepare(
      `UPDATE availability
          SET data_origin='production', verification_method='manual',
              verification_confidence='verified', verified_by='human-reviewer',
              last_verified_at=?, free_quota_value=1234, free_quota_unit='requests',
              free_quota_period='day', rate_limit_rpm=4, daily_limit=4,
              requires_payment_method=1, payment_requirement_known=1,
              verification_notes='Human-curated route review.',
              source_url='https://example.test/human-review',
              source_title='Human review source', source_type='official_docs'
        WHERE id=?`,
    ).run(new Date().toISOString(), "gpt-oss-120b__sambanova");
    db.prepare(
      `UPDATE providers
          SET data_origin='production', verification_confidence='verified',
              requires_payment_method=1, terms_restrictions='Human-reviewed provider terms.',
              last_verified_at=?
        WHERE id='sambanova'`,
    ).run("2026-12-01");
    const beforeHistory = db
      .prepare("SELECT COUNT(*) AS count FROM verification_history WHERE availability_id = ?")
      .get("gpt-oss-120b__sambanova") as { count: number };

    await runSambaNovaCollector({
      apiKey: "test-secret-key",
      fetchImpl: sambaNovaFetch(),
    });
    expect(
      db.prepare(
        `SELECT data_origin, verification_method, verification_confidence, verified_by,
                free_quota_value, free_quota_unit, free_quota_period, rate_limit_rpm,
                daily_limit, requires_payment_method, payment_requirement_known,
                verification_notes, source_url, source_title, source_type
           FROM availability WHERE id = ?`,
      ).get("gpt-oss-120b__sambanova"),
    ).toMatchObject({
      data_origin: "production",
      verification_method: "manual",
      verification_confidence: "verified",
      verified_by: "human-reviewer",
      free_quota_value: 1234,
      free_quota_unit: "requests",
      free_quota_period: "day",
      rate_limit_rpm: 4,
      daily_limit: 4,
      requires_payment_method: 1,
      payment_requirement_known: 1,
      verification_notes: "Human-curated route review.",
      source_url: "https://example.test/human-review",
      source_title: "Human review source",
      source_type: "official_docs",
    });
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM verification_history WHERE availability_id = ?")
        .get("gpt-oss-120b__sambanova"),
    ).toEqual(beforeHistory);
    expect(
      db.prepare(
        "SELECT data_origin, verification_confidence, requires_payment_method, terms_restrictions, last_verified_at FROM providers WHERE id='sambanova'",
      ).get(),
    ).toEqual({
      data_origin: "production",
      verification_confidence: "verified",
      requires_payment_method: 1,
      terms_restrictions: "Human-reviewed provider terms.",
      last_verified_at: "2026-12-01",
    });
  });
});
