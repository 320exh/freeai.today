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

  it("uses listing language for fresh live-provider observations without implying inference success", () => {
    for (const providerId of ["groq", "openrouter", "google", "sambanova"]) {
      const html = renderToStaticMarkup(createElement(StatusPill, {
        status: "available",
        showContext: true,
        providerId,
        dataOrigin: "live_collector",
        collectionMode: "live",
        freshness: "likely",
      }));

      expect(html).toContain("Status:</span>Listed");
      expect(html.toLowerCase()).toContain("inference");
    }
  });

  it("labels OpenRouter catalog evidence as listed, or last listed when stale", () => {
    const common = {
      status: "available" as const,
      showContext: true,
      providerId: "openrouter",
      dataOrigin: "live_collector" as const,
      collectionMode: "live" as const,
    };
    expect(
      renderToStaticMarkup(createElement(StatusPill, { ...common, freshness: "likely" })),
    ).toContain("Status:</span>Listed");
    expect(
      renderToStaticMarkup(createElement(StatusPill, { ...common, freshness: "stale" })),
    ).toContain("Status:</span>Last listed");
  });

  it("does not present automated confidence as human verification", () => {
    const html = renderToStaticMarkup(
      createElement(ConfidenceBadge, {
        conf: "verified",
        dataOrigin: "live_collector",
        freshness: "likely",
      }),
    );
    expect(html).toContain("Source verified");
    expect(html).not.toContain("Human verified");
  });
});
