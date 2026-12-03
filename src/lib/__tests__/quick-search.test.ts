import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QuickSearch } from "@/components/QuickSearch";
import { getQuickSearchIndex } from "@/lib/queries";
import { searchQuickSearch, type QuickSearchEntry } from "@/lib/quick-search";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
}));

const entries: QuickSearchEntry[] = [
  { id: "delta-v2", name: "Delta Model", type: "model" },
  { id: "provider-delta", name: "Delta Provider", type: "provider" },
  { id: "harness-delta", name: "Delta Harness", type: "harness" },
  { id: "alpha-model", name: "Alpha Model", type: "model" },
];

describe("site-wide quick search", () => {
  it("matches entity names and IDs and groups model, provider, and harness results", () => {
    expect(searchQuickSearch(entries, "DELTA")).toEqual([
      { ...entries[0], href: "/models/delta-v2" },
      { ...entries[1], href: "/providers/provider-delta" },
      { ...entries[2], href: "/harnesses/harness-delta" },
    ]);

    expect(searchQuickSearch(entries, "provider-delta")).toEqual([
      { ...entries[1], href: "/providers/provider-delta" },
    ]);
    expect(searchQuickSearch(entries, "delta-v2")).toEqual([
      { ...entries[0], href: "/models/delta-v2" },
    ]);
  });

  it("ranks exact matches first and safely encodes entity IDs in detail links", () => {
    const rankingEntries: QuickSearchEntry[] = [
      { id: "alpha-1", name: "Alpha One", type: "model" },
      { id: "other", name: "Alpha", type: "model" },
      { id: "alpha", name: "Other", type: "model" },
      { id: "vendor/model #1", name: "Encoded", type: "provider" },
    ];

    expect(searchQuickSearch(rankingEntries, "alpha").slice(0, 3).map(({ id }) => id))
      .toEqual(["other", "alpha", "alpha-1"]);
    expect(searchQuickSearch(rankingEntries, "encoded")[0].href)
      .toBe("/providers/vendor%2Fmodel%20%231");
  });

  it("returns no results for blank or unmatched queries", () => {
    expect(searchQuickSearch(entries, "   ")).toEqual([]);
    expect(searchQuickSearch(entries, "missing")).toEqual([]);
  });

  it("loads only model, provider, and harness names and IDs for the client index", () => {
    const index = getQuickSearchIndex();

    expect(new Set(index.map(({ type }) => type))).toEqual(new Set(["model", "provider", "harness"]));
    expect(index.length).toBeGreaterThan(0);
    expect(index.every((entry) => Object.keys(entry).sort().join(",") === "id,name,type")).toBe(true);
  });

  it("renders a shortcut trigger and connected combobox/listbox semantics", () => {
    const html = renderToStaticMarkup(createElement(QuickSearch, { entries }));

    expect(html).toContain('aria-keyshortcuts="/"');
    expect(html).toContain('aria-controls="catalog-search-dialog"');
    expect(html).toContain('id="catalog-search-dialog" role="dialog"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-controls="catalog-search-results"');
    expect(html).toContain('id="catalog-search-results" role="listbox"');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).toContain('hidden=""');
  });
});
