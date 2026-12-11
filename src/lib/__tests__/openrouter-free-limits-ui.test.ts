import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import ProviderPage from "@/app/(app)/providers/[id]/page";
import { resetDb } from "@/lib/db";

beforeEach(() => {
  resetDb();
});

describe("OpenRouter free request limits note", () => {
  it("explains platform-wide free-variant limits without implying per-model quotas or openrouter/free coverage", async () => {
    const html = renderToStaticMarkup(
      await ProviderPage({ params: Promise.resolve({ id: "openrouter" }) }),
    );

    expect(html).toContain("OpenRouter free request limits");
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
});
