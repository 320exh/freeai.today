import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navigationMock = vi.hoisted(() => ({
  push: vi.fn(),
  search: "",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigationMock.push }),
  usePathname: () => "/models",
  useSearchParams: () => new URLSearchParams(navigationMock.search),
}));

import { FilterBar } from "@/components/FilterBar";

describe("filter result announcements", () => {
  beforeEach(() => {
    navigationMock.push.mockReset();
    navigationMock.search = "";
  });

  function renderFilterBar(resultCount: number, resultNoun: { singular: string; plural: string }) {
    return renderToStaticMarkup(
      createElement(FilterBar, {
        providers: [],
        harnesses: [],
        resultCount,
        resultNoun,
      }),
    );
  }

  it("renders the polite live region before any filter change", () => {
    const html = renderFilterBar(8, { singular: "model", plural: "models" });

    expect(html).toContain('role="status" aria-live="polite" aria-atomic="true"');
    expect(html).toContain(">8 models match</p>");
  });

  it("uses the correct singular count for model results", () => {
    const html = renderFilterBar(1, { singular: "model", plural: "models" });

    expect(html).toContain(">1 model matches</p>");
  });

  it("announces free-route counts rather than labeling them as models", () => {
    const html = renderFilterBar(0, { singular: "free route", plural: "free routes" });

    expect(html).toContain(">0 free routes match</p>");
  });

  it("clarifies the no-payment-method requirement and keeps the unknown caveat associated", () => {
    const html = renderFilterBar(8, { singular: "free route", plural: "free routes" });

    expect(html).toContain("No payment method required");
    expect(html).toContain('aria-describedby="filter-nopay-help"');
    expect(html).toContain('id="filter-nopay-help"');
    expect(html).toContain("Routes with unknown payment requirements are excluded.");
    expect(html).toContain("Signup or an API key may still be required.");
  });
});
