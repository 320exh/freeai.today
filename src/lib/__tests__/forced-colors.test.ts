import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfidenceBadge, FreshnessBadge, StatusIcon, StatusPill } from "@/components/ui";

describe("forced-colors status labels", () => {
  it("exposes a status-specific hook and accessible name for the compact icon", () => {
    const html = renderToStaticMarkup(createElement(StatusIcon, { status: "unavailable" }));

    expect(html).toContain('data-status="unavailable"');
    expect(html).toContain('aria-label="Unavailable"');
  });

  it("keeps status, freshness, and confidence meanings in visible text", () => {
    expect(renderToStaticMarkup(createElement(StatusPill, { status: "degraded" }))).toContain("Degraded");
    expect(renderToStaticMarkup(createElement(FreshnessBadge, { tier: "stale" }))).toContain("Stale");
    expect(renderToStaticMarkup(createElement(ConfidenceBadge, { conf: "verified" }))).toContain("Verified");
  });
});
