import { afterEach, describe, expect, it } from "vitest";
import {
  constructionPage,
  isPreviewPasscodeConfigured,
  safePreviewReturnTo,
  verifyPreviewBasicAuth,
} from "@/lib/private-preview-mode";

const originalPasscode = process.env.PREVIEW_PASSCODE;

afterEach(() => {
  if (originalPasscode === undefined) {
    delete process.env.PREVIEW_PASSCODE;
  } else {
    process.env.PREVIEW_PASSCODE = originalPasscode;
  }
});

describe("archived private-preview helpers", () => {
  it("requires a configured passcode and validates the preview Basic Auth credentials", () => {
    delete process.env.PREVIEW_PASSCODE;
    expect(isPreviewPasscodeConfigured()).toBe(false);
    expect(verifyPreviewBasicAuth(`Basic ${Buffer.from("preview:test").toString("base64")}`)).toBe(false);

    process.env.PREVIEW_PASSCODE = "test-passcode";
    expect(isPreviewPasscodeConfigured()).toBe(true);
    expect(verifyPreviewBasicAuth(`Basic ${Buffer.from("preview:test-passcode").toString("base64")}`)).toBe(true);
    expect(verifyPreviewBasicAuth(`Basic ${Buffer.from("other:test-passcode").toString("base64")}`)).toBe(false);
    expect(verifyPreviewBasicAuth(`Basic ${Buffer.from("preview:wrong").toString("base64")}`)).toBe(false);
  });

  it("accepts only safe same-origin return paths", () => {
    const origin = "https://freeai.today";
    expect(safePreviewReturnTo("/models?q=free", origin)).toBe("/models?q=free");
    expect(safePreviewReturnTo("/", origin)).toBe("/dashboard");
    expect(safePreviewReturnTo("/?preview=unlock", origin)).toBe("/dashboard");
    expect(safePreviewReturnTo("//other.example/path", origin)).toBe("/dashboard");
    expect(safePreviewReturnTo("https://other.example/path", origin)).toBe("/dashboard");
  });

  it("renders the reusable no-store, noindex construction screen", async () => {
    const response = constructionPage("/models");
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(html).toContain("This site is under construction.");
    expect(html).toContain('name="returnTo" value="/models"');
    expect(html).toContain('<span class="wordmark">FreeAI<span class="today">.today</span></span>');
  });
});
