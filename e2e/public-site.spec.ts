import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3000";
const PUBLIC_PAGES = [
  "/",
  "/dashboard",
  "/free",
  "/models",
  "/models/gpt-4o-mini",
  "/providers",
  "/providers/google",
  "/harnesses",
  "/harnesses/opencode",
  "/best",
  "/compare",
  "/changes",
  "/api-docs",
];
const PUBLIC_API_PATHS = [
  "/api/changes",
  "/api/providers",
  "/api/providers/google/free-models",
  "/api/harnesses/opencode/free-models",
  "/api/models/gpt-4o-mini",
  "/api/models/free",
];
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

function absoluteUrl(path: string): string {
  return new URL(path, BASE_URL).toString();
}

test("all public pages render without uncaught browser errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`page: ${error.message}`));

  for (const route of PUBLIC_PAGES) {
    const response = await page.goto(route);
    expect(response?.status(), `${route} should return HTTP 200`).toBe(200);
    await expect(page.locator("main#content"), `${route} should render the app shell`).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test("the root redirects to the public dashboard without preview credentials", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto(absoluteUrl("/"));

  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(
    page.getByRole("heading", { name: /Which AI models can you use/ }),
  ).toBeVisible();

  const formerUnlock = await context.request.get(
    absoluteUrl("/?preview=unlock&returnTo=%2Fdashboard"),
    { maxRedirects: 0 },
  );
  expect(formerUnlock.status()).toBe(307);
  expect(formerUnlock.headers()["www-authenticate"]).toBeUndefined();
  await context.close();
});

test("public APIs are accessible without preview credentials", async ({ browser }) => {
  const context = await browser.newContext();

  try {
    const health = await context.request.get(absoluteUrl("/api/health"));
    expect(health.status()).toBe(200);

    for (const path of PUBLIC_API_PATHS) {
      const response = await context.request.get(absoluteUrl(path));
      expect(response.status(), path).toBe(200);
      expect(response.headers()["cache-control"], path)
        .toBe("public, max-age=60, stale-while-revalidate=300");

      const etag = response.headers().etag;
      if (!etag) throw new Error(`${path} did not return an ETag`);
      expect(etag, `${path} should have a weak ETag`).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);

      const notModified = await context.request.get(absoluteUrl(path), {
        headers: { "If-None-Match": etag },
      });
      expect(notModified.status(), path).toBe(304);
      expect(await notModified.text(), path).toBe("");
    }
  } finally {
    await context.close();
  }
});

test("Groq provider limits are scoped to models and the organization", async ({ page }) => {
  await page.goto("/providers/groq");

  const limits = page.locator("#groq-limit-scope");
  await expect(limits).toBeVisible();
  await expect(limits).toContainText("Published Free Plan limits vary by model.");
  await expect(limits).toContainText("Your organization’s actual limits are shown in the Groq Console.");
  await expect(limits).toContainText("Use the linked model pages below for recorded limits.");
  await expect(limits.getByRole("link", { name: "Official rate-limit table" }))
    .toHaveAttribute("href", "https://console.groq.com/docs/rate-limits");

  const providerFacts = page.getByRole("complementary", { name: "Provider facts" });
  await expect(providerFacts.getByText("Rate limit", { exact: true })).toHaveCount(0);
  await expect(providerFacts.getByText("Daily limit", { exact: true })).toHaveCount(0);
  await expect(providerFacts.getByText("14,400", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("table").getByRole("link").first()).toHaveAttribute("href", /^\/models\//);
});

test("Groq model-route limits link published and organization-specific guidance", async ({ page }) => {
  await page.goto("/models/llama-3.3-70b");

  const routeCards = page.locator("ol.sheet.ruled > li");
  const groqRoute = routeCards.filter({ has: page.locator('a[href="/providers/groq"]') });
  const togetherRoute = routeCards.filter({ has: page.locator('a[href="/providers/together"]') });
  const limitNote = groqRoute.locator("#groq-route-limit-context");

  await expect(groqRoute).toHaveCount(1);
  await expect(limitNote).toContainText("Published Free Plan limits vary by model.");
  await expect(limitNote).toContainText("your organization’s actual limits are shown in the");
  await expect(limitNote.getByRole("link", { name: "official rate-limit table" }))
    .toHaveAttribute("href", "https://console.groq.com/docs/rate-limits");
  await expect(limitNote.getByRole("link", { name: "Groq Console" }))
    .toHaveAttribute("href", "https://console.groq.com/settings/limits");

  await expect(groqRoute).toContainText("14,400 req/day");
  await expect(groqRoute).toContainText("14,400 requests/day");
  await expect(groqRoute).toContainText("30/min");
  await expect(groqRoute).toContainText("Unknown (not confirmed)");

  await expect(togetherRoute).toHaveCount(1);
  await expect(togetherRoute.locator("#groq-route-limit-context")).toHaveCount(0);
});

test("model filter survives a round-trip through the URL", async ({ page }) => {
  await page.goto("/models");

  const search = page.getByRole("searchbox", { name: "Search models, providers, families" });
  await search.fill("GPT-4o mini");
  await page.getByRole("button", { name: "Search", exact: true }).click();

  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("GPT-4o mini");
  await expect(page.getByRole("link", { name: "GPT-4o mini" }).first()).toBeVisible();
  await page.reload();
  await expect(search).toHaveValue("GPT-4o mini");
});

test("free-route Coding sort ranks recorded coding capability ahead of quality", async ({ page }) => {
  await page.goto("/free?provider=google&sort=coding");

  const names = await page
    .locator("ol.sheet.ruled > li a[href^='/models/']")
    .allTextContents();
  const flashIndex = names.indexOf("Gemini 2.0 Flash");
  const flashLiteIndex = names.indexOf("Gemini 2.0 Flash-Lite");

  expect(flashIndex).toBeGreaterThanOrEqual(0);
  expect(flashLiteIndex).toBeGreaterThanOrEqual(0);
  expect(flashIndex).toBeLessThan(flashLiteIndex);
});

test("coding-filter empty state explains that missing capability data is not a negative claim", async ({ page }) => {
  await page.goto("/free?coding=1&q=no-free-model-matches-this-search");

  await expect(page.getByRole("status")).toHaveText("0 free routes match");
  await expect(page.getByText("No free routes match these filters.")).toBeVisible();
  await expect(
    page.getByText(
      "With Coding selected, only routes whose model has a recorded coding score of 4/5 or higher can match.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("A missing score does not establish whether a model can code."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Reset filters" })).toHaveAttribute("href", "/free");
});

test("payment-method filter wording and behavior work on desktop and mobile", async ({ browser }) => {
  const viewports = [
    { name: "desktop", width: 1280, height: 900 },
    { name: "mobile", width: 390, height: 844, isMobile: true, hasTouch: true },
  ] as const;

  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      ...("isMobile" in viewport ? { isMobile: viewport.isMobile, hasTouch: viewport.hasTouch } : {}),
    });

    try {
      const page = await context.newPage();
      await page.goto("/free?provider=openrouter");

      if (viewport.name === "mobile") {
        await page.getByRole("button", { name: "Show filters" }).click();
      }

      const noPayment = page.getByRole("button", {
        name: "No payment method required",
        exact: true,
      });
      await expect(noPayment).toBeVisible();
      await expect(noPayment).toHaveAttribute("aria-describedby", "filter-nopay-help");
      await expect(page.locator("#filter-nopay-help")).toHaveText(
        "Routes with unknown payment requirements are excluded. Signup or an API key may still be required.",
      );
      await expect(page.getByRole("status")).toHaveText(/^[1-9]\d* free routes match$/);

      const apiResponse = await page.request.get(
        new URL("/api/models/free?provider=openrouter&noPayment=true", page.url()).toString(),
      );
      expect(apiResponse.status()).toBe(200);
      expect(((await apiResponse.json()) as { count: number }).count).toBe(0);

      await noPayment.click();
      await expect.poll(() => new URL(page.url()).searchParams.get("nopay")).toBe("1");
      await expect(page.getByRole("status")).toHaveText("0 free routes match");
    } finally {
      await context.close();
    }
  }
});

test("model comparison selection is shareable", async ({ page }) => {
  await page.goto("/compare");

  await page.getByRole("button", { name: "GPT-4o mini", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("ids")).toBe("gpt-4o-mini");
  await expect(
    page.getByRole("table").getByRole("link", { name: "GPT-4o mini" }),
  ).toBeVisible();
});

test("public pages have no serious or critical axe violations", async ({ page }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });

    for (const route of PUBLIC_PAGES) {
      await page.goto(route);
      const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      const severeViolations = results.violations.filter(
        (violation) => violation.impact === "serious" || violation.impact === "critical",
      );

      expect(
        severeViolations.map(({ id, impact, help, nodes }) => ({
          id,
          impact,
          help,
          elements: nodes.map((node) => node.target),
        })),
        `${route} (${colorScheme}) has serious or critical accessibility violations`,
      ).toEqual([]);
    }
  }
});
