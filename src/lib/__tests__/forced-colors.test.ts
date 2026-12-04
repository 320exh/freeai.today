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

  it("keeps the trust signal context visible without requiring a tooltip", () => {
    expect(renderToStaticMarkup(createElement(StatusPill, { status: "available", showContext: true })))
      .toContain("Status:</span>Available");
    expect(renderToStaticMarkup(createElement(FreshnessBadge, { tier: "likely", showContext: true })))
      .toContain("Freshness:</span>Likely");
    expect(renderToStaticMarkup(createElement(ConfidenceBadge, { conf: "likely", showContext: true })))
      .toContain("Confidence:</span>Likely");
  });
});
