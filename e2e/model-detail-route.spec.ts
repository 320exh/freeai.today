import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";

const SOURCE_TITLE = "OpenRouter Models API fixture";
const FIXTURES = [
  {
    id: "openrouter__nvidia/nemotron-3.5-lightning:free",
    name: "NVIDIA Nemotron 3.5 Lightning fixture",
    exactModelId: "nvidia/nemotron-3.5-lightning:free",
  },
  {
    id: "openrouter__plain-model-detail-fixture",
    name: "Plain model detail fixture",
    exactModelId: "plain-model-detail-fixture",
  },
];

function expectedObservationTimes(modelId: string): string {
  const databasePath = process.env.FREEAI_DB_PATH;
  if (!databasePath) throw new Error("FREEAI_DB_PATH is required for model detail fixtures.");

  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const evidence = db
      .prepare(
        "SELECT observed_at, freshness_ttl_ms FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = 'catalog_listing'",
      )
      .get(`${modelId}__openrouter`) as
      | { observed_at: string; freshness_ttl_ms: number }
      | undefined;
    if (!evidence) throw new Error(`Missing evidence fixture for ${modelId}.`);

    const formatter = new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    });
    const observedMs = Date.parse(evidence.observed_at);
    const observed = `${formatter.format(observedMs)} UTC`;
    const expires = `${formatter.format(observedMs + evidence.freshness_ttl_ms)} UTC`;
    return `Observed ${observed} · Expires ${expires}`;
  } finally {
    db.close();
  }
}

for (const fixture of FIXTURES) {
  test(`model-list click-through renders ${fixture.id}`, async ({ page }) => {
    const linkPath = `/models/${fixture.id}`;
    await page.goto("/models");

    const modelLink = page.locator(`a[href="${linkPath}"]`);
    await expect(modelLink, `${fixture.id} should be linked from /models`).toHaveCount(1);
    await expect(modelLink.getByRole("img", { name: "Listed" })).toHaveAttribute(
      "title",
      /inference success, uptime, and account-specific eligibility were not checked/,
    );
    await modelLink.click();

    await expect(page).toHaveURL(new RegExp(`${linkPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    await expect(page.getByRole("heading", { level: 1, name: fixture.name })).toBeVisible();
    await expect(page.getByText(`Exact OpenRouter model ID: ${fixture.exactModelId}`)).toHaveCount(2);
    const evidencePanel = page.locator(".notice").filter({ hasText: "Automated source observation" });
    await expect(evidencePanel).toContainText("Collector evidence; not human/admin review.");
    await expect(evidencePanel).toContainText("do not establish inference success");
    await expect(evidencePanel.getByRole("link", { name: SOURCE_TITLE })).toHaveCount(2);
    await expect(
      page.getByText(expectedObservationTimes(fixture.id), { exact: true }),
    ).toHaveCount(2);

    const canonicalPath = `/models/${encodeURIComponent(fixture.id)}`;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://freeai.today${canonicalPath}`,
    );
  });

  test(`encoded canonical URL resolves ${fixture.id}`, async ({ page }) => {
    const canonicalPath = `/models/${encodeURIComponent(fixture.id)}`;
    const response = await page.goto(canonicalPath);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: fixture.name })).toBeVisible();
  });
}

test("Gemini 2.5 Flash keeps its uptime-monitor title in the initial HTML", async ({ page }) => {
  const response = await page.goto("/models/gemini-2.5-flash");
  expect(response?.status()).toBe(200);
  const html = await response?.text();
  expect(html).toContain("Free access to Gemini 2.5 Flash");
  expect(html).toContain("Archived — deprecated API alias");
  expect(html).toContain('href="/models/gemini-3.5-flash-lite"');
  await expect(page).toHaveTitle(/Free access to Gemini 2\.5 Flash/);
  await expect(page.getByText("Archived — deprecated API alias").first()).toBeVisible();

  const replacementResponse = await page.goto("/models/gemini-3.5-flash-lite");
  expect(replacementResponse?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Gemini 3.5 Flash-Lite" })).toBeVisible();
});

test("Gemini 2.5 Pro stays directly reachable with its official replacement guidance", async ({ page }) => {
  const response = await page.goto("/models/gemini-2.5-pro");
  expect(response?.status()).toBe(200);
  const html = await response?.text();
  expect(html).toContain("Free access to Gemini 2.5 Pro");
  expect(html).toContain("Archived — deprecated API alias");
  expect(html).toContain('href="https://aistudio.google.com/docs/deprecations"');
  await expect(page.getByText("Archived — deprecated API alias").first()).toBeVisible();
});

test("unknown model IDs still return 404", async ({ page }) => {
  for (const path of ["/models/unknown-model-detail-fixture", "/models/unknown/provider/model"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
});
