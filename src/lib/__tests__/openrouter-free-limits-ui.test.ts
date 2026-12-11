import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import ModelPage from "@/app/(app)/models/[...id]/page";
import ProviderPage from "@/app/(app)/providers/[id]/page";
import { getDb, resetDb } from "@/lib/db";
import { seedDatabase } from "@/lib/seed";

beforeEach(() => {
  resetDb();
});

function addModelRoute(modelId: string, providerId: string): void {
  const db = getDb();
  db.prepare("INSERT INTO models (id, name, provider_id) VALUES (?, ?, ?)").run(
    modelId,
    modelId,
    providerId,
  );
  db.prepare(
    "INSERT INTO availability (id, model_id, provider_id, access_type, status) VALUES (?, ?, ?, ?, 'available')",
  ).run(
    `${modelId}__${providerId}`,
    modelId,
    providerId,
    providerId === "openrouter" ? "free_through_aggregator" : "free_tier",
  );
}

async function renderModelDetail(modelId: string): Promise<string> {
  return renderToStaticMarkup(
    await ModelPage({ params: Promise.resolve({ id: modelId.split("/") }) }),
  );
}

describe("OpenRouter free request limits note", () => {
  it("links the OpenRouter Free plan payment badge to official pricing without changing other providers", async () => {
    const openRouter = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "openrouter" }) }),
    );
    const linkedBadge = openRouter.match(
      /<a href="https:\/\/openrouter\.ai\/pricing"[^>]*>[\s\S]*?<\/a>/,
    )?.[0];

    expect(linkedBadge).toContain("Free plan: no payment method required");
    expect(openRouter).not.toContain("No card required");

    const otherProvider = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "google" }) }),
    );
    expect(otherProvider).toContain("No card required");
    expect(otherProvider).not.toContain("Free plan: no payment method required");
  });

  it("explains platform-wide free-variant limits without implying per-model quotas or openrouter/free coverage", async () => {
    const html = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "openrouter" }) }),
    );

    expect(html).toContain("OpenRouter free request limits");
    expect(html).toContain('id="openrouter-free-request-limits"');
    expect(html).toContain("20 requests per minute");
    expect(html).toContain("50 per day below $10 in lifetime credit purchases");
    expect(html).toContain("1,000 per day at $10 or more");
    expect(html).toContain("higher daily tier starting at $9");
    expect(html).toContain("not as a separate quota per model");
    expect(html).toContain("do not show a visitor’s remaining allowance");
    expect(html).toContain("no claim about");
    expect(html).toContain("openrouter/free");
    expect(html).toContain('href="https://openrouter.ai/docs/api-reference/limits"');
  });

  it("does not show OpenRouter’s limits note on other provider pages", async () => {
    const html = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "google" }) }),
    );

    expect(html).not.toContain("OpenRouter free request limits");
  });

  it("links only OpenRouter :free routes to the matching provider note anchor", async () => {
    seedDatabase();
    const openRouterFreeId = "openrouter__author/free-model:free";
    const freeRouterId = "openrouter__openrouter/free";
    const otherProviderFreeId = "google__author/other-model:free";
    addModelRoute(openRouterFreeId, "openrouter");
    addModelRoute(freeRouterId, "openrouter");
    addModelRoute(otherProviderFreeId, "google");

    const eligible = await renderModelDetail(openRouterFreeId);
    expect(eligible).toContain("See OpenRouter’s shared free request limits");
    expect(eligible).toContain('href="/providers/openrouter#openrouter-free-request-limits"');
    const eligiblePaymentField = eligible.match(
      /<dt[^>]*>Payment<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/,
    )?.[1];
    expect(eligiblePaymentField).toContain("Unknown (not confirmed)");
    expect(eligiblePaymentField).toContain(
      "OpenRouter documents that its base free allowance requires no credit purchase.",
    );
    expect(eligiblePaymentField).toContain(
      'href="/providers/openrouter#openrouter-free-request-limits"',
    );
    expect(eligiblePaymentField).not.toContain("No card required");

    const freeRouter = await renderModelDetail(freeRouterId);
    expect(freeRouter).not.toContain("See OpenRouter’s shared free request limits");
    expect(freeRouter).not.toContain(
      "OpenRouter documents that its base free allowance requires no credit purchase.",
    );

    const otherProvider = await renderModelDetail(otherProviderFreeId);
    expect(otherProvider).not.toContain("See OpenRouter’s shared free request limits");
    expect(otherProvider).not.toContain(
      "OpenRouter documents that its base free allowance requires no credit purchase.",
    );

    const providerPage = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "openrouter" }) }),
    );
    expect(providerPage).toContain('id="openrouter-free-request-limits"');
  });
});
