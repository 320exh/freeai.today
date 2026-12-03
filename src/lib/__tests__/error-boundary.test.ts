import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ErrorBoundary from "@/app/error";

describe("app error boundary", () => {
  it("shows only the safe digest, never the raw error message", () => {
    const internalError = Object.assign(
      new Error("SQLITE_CANTOPEN: C:\\private\\data\\freeai.db"),
      { digest: "safe-reference-123" },
    );
    const html = renderToStaticMarkup(
      createElement(ErrorBoundary, { error: internalError, reset: () => {} }),
    );

    expect(html).toContain("Reference: safe-reference-123");
    expect(html).not.toContain(internalError.message);
  });

  it("does not render an empty reference when the digest is absent", () => {
    const html = renderToStaticMarkup(
      createElement(ErrorBoundary, { error: new Error("internal failure"), reset: () => {} }),
    );

    expect(html).not.toContain("undefined");
    expect(html).not.toContain("internal failure");
  });
});
