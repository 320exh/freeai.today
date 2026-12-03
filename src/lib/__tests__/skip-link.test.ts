import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ErrorBoundary from "@/app/error";
import NotFound from "@/app/not-found";
import { SkipLink } from "@/components/SkipLink";

describe("skip to content", () => {
  it("renders the first-tab link and targets the content landmark", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(SkipLink),
        createElement("main", { id: "content", tabIndex: -1 }, "Page content"),
      ),
    );

    expect(html.indexOf('href="#content"')).toBeLessThan(html.indexOf("<main"));
    expect(html).toContain('id="content" tabindex="-1"');
    expect(html).toContain(">Skip to content</a>");
  });

  it.each(["error", "not-found"] as const)(
    "includes the link and focusable main in the standalone %s shell",
    (kind) => {
      const html =
        kind === "error"
          ? renderToStaticMarkup(
              createElement(ErrorBoundary, {
                error: new Error("internal error"),
                reset: () => {},
              }),
            )
          : renderToStaticMarkup(createElement(NotFound));

      expect(html.indexOf('href="#content"')).toBeLessThan(html.indexOf("<header"));
      expect(html).toContain('id="content" tabindex="-1"');
    },
  );
});
