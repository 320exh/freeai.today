import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { LOCAL_PREVIEW_AUTHORIZATION } from "./test-credentials";

const BASE_URL = "http://127.0.0.1:3000";
const PUBLIC_PAGES = [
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

test("the preview gate shows construction, challenges unlock, and accepts local credentials", async ({ browser }) => {
  const lockedContext = await browser.newContext({
    extraHTTPHeaders: { authorization: "" },
  });
  const lockedPage = await lockedContext.newPage();
  await lockedPage.goto(absoluteUrl("/dashboard"));
  await expect(lockedPage.getByText("This site is under construction.")).toBeVisible();
  await expect(lockedPage.getByRole("button", { name: "Preview the site" })).toBeVisible();

  const unlockResponse = await lockedContext.request.get(
    absoluteUrl("/?preview=unlock&returnTo=%2Fdashboard"),
    { maxRedirects: 0 },
  );
  expect(unlockResponse.status()).toBe(401);
  expect(unlockResponse.headers()["www-authenticate"]).toContain("FreeAI.today Preview Unlock");

  for (const colorScheme of ["light", "dark"] as const) {
    await lockedPage.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const constructionAxe = await new AxeBuilder({ page: lockedPage })
      .withTags(AXE_TAGS)
      .analyze();
    expect(
      constructionAxe.violations.filter(
        (violation) => violation.impact === "serious" || violation.impact === "critical",
      ),
      `construction gate (${colorScheme}) has serious or critical accessibility violations`,
    ).toEqual([]);
  }

  await lockedContext.close();

  const unlockedContext = await browser.newContext({
    extraHTTPHeaders: { authorization: LOCAL_PREVIEW_AUTHORIZATION },
  });
  const unlockedPage = await unlockedContext.newPage();
  await unlockedPage.goto(absoluteUrl("/?preview=unlock&returnTo=%2Fdashboard"));
  await expect(unlockedPage).toHaveURL(/\/dashboard$/);
  await expect(
    unlockedPage.getByRole("heading", { name: /Which AI models can you use/ }),
  ).toBeVisible();
  await unlockedContext.close();
});

test("approved public GET APIs are cacheable without preview credentials", async ({ browser }) => {
  const context = await browser.newContext({
    extraHTTPHeaders: { authorization: "" },
  });

  try {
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
