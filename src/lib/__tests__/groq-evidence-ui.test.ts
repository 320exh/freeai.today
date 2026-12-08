import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/collectors/openrouter";
import { GROQ_CLAIM_TTL_MS, GROQ_PROVIDER_ID } from "@/lib/collectors/groq";
import { runGroqCollector, runOpenRouterCollector } from "@/lib/collectors/run";
import { getDb, resetDb } from "@/lib/db";
import { getModelView, getModelViews, queryModels } from "@/lib/queries";
import { ModelList } from "@/components/ModelCard";
import ModelsPage from "@/app/(app)/models/page";
import ModelPage from "@/app/(app)/models/[...id]/page";

const navigationMock = vi.hoisted(() => ({ push: vi.fn(), search: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigationMock.push }),
  usePathname: () => "/models",
  useSearchParams: () => new URLSearchParams(navigationMock.search),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

function groqFetch(catalogIds: string[], freePlanIds: string[]): FetchLike {
  const rows = freePlanIds
    .map((id) => `<tr><td>${id}</td><td>30</td><td>1000</td><td>8000</td></tr>`)
    .join("");
  const html = `<h2>Free Plan</h2><table>
    <tr><th>MODEL ID</th><th>RPM</th><th>RPD</th><th>TPM</th></tr>${rows}
  </table>`;

  return vi.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({
      data: catalogIds.map((id) => ({ id, active: true })),
    }),
    text: async () => html,
  })) as unknown as FetchLike;
}

function openRouterFetch(): FetchLike {
  return vi.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({
      data: [{
        id: "meta-llama/llama-3.1-8b:free",
        name: "Llama 3.1 8B Free",
        context_length: 8192,
        architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        pricing: { prompt: "0", completion: "0", request: "0" },
      }],
    }),
    text: async () => "",
  })) as unknown as FetchLike;
}

async function renderModelsPage(searchParams: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await ModelsPage({ searchParams: Promise.resolve(searchParams) }),
  );
}

async function renderModelDetail(id: string): Promise<string> {
  return renderToStaticMarkup(
    await ModelPage({
      params: Promise.resolve({ id: id.split("/") }),
    }),
  );
}

function modelListMarkup(): string {
  return renderToStaticMarkup(
    createElement(ModelList, { models: queryModels({ sort: "live-first" }) }),
  );
}

beforeEach(() => {
  navigationMock.push.mockReset();
  navigationMock.search = "";
  resetDb();
});

describe("Groq evidence in the normal model pages", () => {
  it("keeps a fresh explicit withheld observation for an exact ID absent from the Free Plan list", async () => {
    const listedId = "openai/gpt-oss-20b";
    const withheldId = "allam-2-7b";
    const report = await runGroqCollector({
      apiKey: "test-key",
      fetchImpl: groqFetch([listedId], [listedId, withheldId]),
    });
    expect(report.status).toBe("success");
    expect(report.evidenceExpectations?.exactModelIds).toContain(withheldId);

    const db = getDb();
    const availability = db.prepare(
      "SELECT COUNT(*) AS count FROM availability WHERE id = ?",
    ).get(`${withheldId}__groq`) as { count: number };
    expect(availability.count).toBe(0);

    const evidence = db.prepare(
      `SELECT claim_key, value_json
         FROM availability_claim_evidence
        WHERE availability_id = ?
        ORDER BY claim_key`,
    ).all(`${withheldId}__groq`) as { claim_key: string; value_json: string }[];
    expect(evidence.map(({ claim_key }) => claim_key)).toEqual([
      "catalog_listing",
      "free_plan_inclusion",
    ]);
    expect(JSON.parse(evidence[0].value_json)).toMatchObject({
      exactModelId: withheldId,
      listed: false,
    });
    expect(JSON.parse(evidence[1].value_json)).toMatchObject({
      exactModelId: withheldId,
      included: true,
    });
  });

  it("keeps OpenRouter catalog evidence labeled as listed on the slash-ID detail route", async () => {
    const report = await runOpenRouterCollector({ fetchImpl: openRouterFetch() });
    expect(report.status).toBe("success");

    const detail = await renderModelDetail("openrouter__meta-llama/llama-3.1-8b:free");
    expect(detail).toContain("Catalog listing · current");
    expect(detail).toContain("Exact OpenRouter model ID:");
    expect(detail).toContain("meta-llama/llama-3.1-8b:free");
    expect(detail).toContain(" · listed</div>");
    expect(detail).not.toContain(" · inactive</div>");
    expect(detail).not.toContain("After free");
    expect(detail).not.toContain("Reported token prices");
  });

  it("shows a route as listed only when both fresh exact-ID observations match", async () => {
    const modelId = "qwen/qwen3.8-27b";
    const report = await runGroqCollector({
      apiKey: "test-key",
      fetchImpl: groqFetch([modelId], [modelId]),
    });
    expect(report.status).toBe("success");

    const model = getModelViews().find((entry) => entry.id === modelId);
    const route = model?.routes.find((entry) => entry.availability.providerId === GROQ_PROVIDER_ID);
    expect(route?.freshness).toBe("likely");
    expect(route?.claimEvidence).toHaveLength(2);
    expect(route?.claimEvidence.every((claim) => claim.freshness === "current")).toBe(true);

    const listing = await renderModelsPage();
    expect(listing).toContain(modelId);
    expect(listing).toContain("Listed");
    expect(listing).toContain("Likely");
    expect(listing).not.toContain("qwen/qwen3.6-27b");

    const detail = await renderModelDetail(modelId);
    expect(detail).toContain("Catalog listing · current");
    expect(detail).toContain("Free Plan inclusion · current");
    expect(detail).toContain("account-specific eligibility");
    expect(detail).not.toContain("After free");
    expect(detail).not.toContain("Reported token prices");
  });

  it("marks the route last-listed and stale when either exact-ID observation is missing", async () => {
    const modelId = "openai/gpt-oss-20b";
    const availabilityId = `${modelId}__groq`;
    await runGroqCollector({
      apiKey: "test-key",
      fetchImpl: groqFetch([modelId], [modelId]),
    });
    getDb().prepare(
      "DELETE FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'free_plan_inclusion'",
    ).run(availabilityId);

    const route = getModelView(modelId)?.routes.find(
      (entry) => entry.availability.providerId === GROQ_PROVIDER_ID,
    );
    expect(route?.freshness).toBe("stale");
    expect(route?.claimEvidence.map((claim) => claim.claimKey)).toEqual(["catalog_listing"]);

    const listing = modelListMarkup();
    expect(listing).toContain("Last listed");
    expect(listing).toContain("Stale");

    const detail = await renderModelDetail(modelId);
    expect(detail).toContain("Last listed");
    expect(detail).toContain("Stale");
    expect(detail).toContain("Catalog listing · current");
    expect(detail).not.toContain("Free Plan inclusion · current");
  });

  it("keeps expired claims visible after a failed refresh without extending their expiry", async () => {
    const modelId = "openai/gpt-oss-20b";
    const availabilityId = `${modelId}__groq`;
    const observedAt = new Date(Date.now() - GROQ_CLAIM_TTL_MS - 60_000);
    await runGroqCollector({
      apiKey: "test-key",
      now: observedAt,
      fetchImpl: groqFetch([modelId], [modelId]),
    });

    const db = getDb();
    const before = db.prepare(
      "SELECT claim_key, observed_at FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(availabilityId);
    expect(getModelView(modelId)?.routes[0]?.freshness).toBe("stale");

    const failed = await runGroqCollector({
      apiKey: "test-key",
      fetchImpl: vi.fn().mockRejectedValue(new Error("mocked network failure")) as unknown as FetchLike,
    });
    expect(failed.status).toBe("failed");
    expect(db.prepare(
      "SELECT claim_key, observed_at FROM availability_claim_evidence WHERE availability_id = ? ORDER BY claim_key",
    ).all(availabilityId)).toEqual(before);

    const listing = modelListMarkup();
    expect(listing).toContain("Last listed");
    expect(listing).toContain("Stale");
    const detail = await renderModelDetail(modelId);
    expect(detail).toContain("Catalog listing · expired");
    expect(detail).toContain("Free Plan inclusion · expired");
  });

  it("shows unsupported access as unknown, excludes it from /models, and preserves human review history", async () => {
    const oldId = "qwen/qwen3.6-27b";
    const newId = "qwen/qwen3.8-27b";
    const oldAvailabilityId = `${oldId}__groq`;
    await runGroqCollector({
      apiKey: "test-key",
      fetchImpl: groqFetch([oldId], [oldId]),
    });

    const db = getDb();
    db.prepare(
      `UPDATE availability
          SET data_origin='production', verification_method='manual',
              verification_confidence='verified', verified_by='human-reviewer',
              last_verified_at=?
        WHERE id=?`,
    ).run(new Date().toISOString(), oldAvailabilityId);
    db.prepare(
      `INSERT INTO verification_history
        (id, availability_id, model_id, provider_id, verified_by, verified_at,
         previous_confidence, previous_status, new_confidence, new_status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "qwen-human-review",
      oldAvailabilityId,
      oldId,
      GROQ_PROVIDER_ID,
      "human-reviewer",
      new Date().toISOString(),
      "likely",
      "available",
      "verified",
      "available",
      "Human review recorded before automated refresh.",
    );

    const report = await runGroqCollector({
      apiKey: "test-key",
      // The Free Plan now lists 3.8, but the active catalog does not. Neither ID
      // may inherit the other's evidence.
      fetchImpl: groqFetch(["openai/gpt-oss-20b"], [newId, "openai/gpt-oss-20b"]),
    });
    expect(report.status).toBe("success");

    const oldRoute = db.prepare(
      `SELECT is_active, status, data_origin, verification_method,
              verification_confidence, verified_by
         FROM availability WHERE id=?`,
    ).get(oldAvailabilityId);
    expect(oldRoute).toEqual({
      is_active: 0,
      status: "unknown",
      data_origin: "production",
      verification_method: "manual",
      verification_confidence: "verified",
      verified_by: "human-reviewer",
    });
    expect(db.prepare(
      "SELECT COUNT(*) AS count FROM availability WHERE model_id=? AND provider_id=?",
    ).get(newId, GROQ_PROVIDER_ID)).toMatchObject({ count: 0 });
    expect(db.prepare(
      "SELECT COUNT(*) AS count FROM verification_history WHERE id='qwen-human-review'",
    ).get()).toMatchObject({ count: 1 });

    const listing = await renderModelsPage();
    expect(listing).not.toContain(oldId);
    expect(listing).not.toContain(newId);

    const detail = await renderModelDetail(oldId);
    expect(detail).toContain("Free access not confirmed");
    expect(detail).toContain(">Unknown</span>");
    expect(detail).toContain("Catalog listing: not listed");
    expect(detail).toContain("Free Plan inclusion: not included");
    expect(detail).toContain("by human-reviewer");
    expect(detail).toContain("Human review recorded before automated refresh.");
    expect(detail).toContain("Unknown does not mean paid or unavailable.");
  });
});
