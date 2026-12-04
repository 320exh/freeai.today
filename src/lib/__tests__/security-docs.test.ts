import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DOCS_ROOT = process.cwd();
const LINKED_SECURITY_DOCS = [
  "API.md",
  "ARCHITECTURE.md",
  "CONTRIBUTING.md",
  "DATA_VERIFICATION.md",
  "DEPLOY.md",
  "README.md",
];

const STALE_SECURITY_CLAIMS = [
  /\bnot authenticated yet\b/i,
  /GET\s+`\/api\/admin\/collect\/\*`[\s\S]{0,100}\bno auth required\b/i,
  /GET\s+`\/api\/admin\/collect\/\*`[\s\S]{0,100}\bremain accessible\b/i,
  /collector identities?\s*\([^)]*collector:openrouter[^)]*collector:gemini/i,
  /remove the temporary gate from\s+`src\/middleware\.ts`/i,
];

function readRepoFile(path: string): string {
  return readFileSync(resolve(DOCS_ROOT, path), "utf8");
}

describe("security documentation", () => {
  it("links maintained project docs to the canonical access model", () => {
    for (const path of LINKED_SECURITY_DOCS) {
      expect(readRepoFile(path), path).toContain("SECURITY.md");
    }
  });

  it("does not reintroduce known stale authentication claims", () => {
    for (const path of [...LINKED_SECURITY_DOCS, "SECURITY.md"]) {
      const contents = readRepoFile(path);
      for (const claim of STALE_SECURITY_CLAIMS) {
        expect(contents, `${path} contains stale claim ${claim}`).not.toMatch(claim);
      }
    }

    const apiPage = readRepoFile("src/app/(app)/api-docs/page.tsx");
    expect(apiPage).not.toMatch(/\bno auth required\b/i);
    expect(apiPage).not.toMatch(/preview gate remains active/i);
    expect(apiPage).toMatch(/require no credentials/i);
  });

  it("lists the current protected routes and collector provenance in SECURITY.md", () => {
    const security = readRepoFile("SECURITY.md");
    expect(security).toMatch(/private construction screen and passcode gate are \*\*not active\*\*/i);
    expect(security).toMatch(/setting `PREVIEW_PASSCODE` does not change public access/i);
    for (const surface of [
      "`ADMIN_USERNAME`",
      "`ADMIN_PASSWORD_HASH`",
      "`/admin`",
      "`/api/admin/*`",
      "`GET /api/verification-queue`",
      "`GET /api/health`",
      "`requireAdmin()`",
      "`collector:openrouter`",
      "`collector:google`",
      "`collector:groq`",
    ]) {
      expect(security).toContain(surface);
    }
  });

  it("keeps a reactivation guide for the private-preview screen and passcode gate", () => {
    const security = readRepoFile("SECURITY.md");
    const guide = readRepoFile("PRIVATE_PREVIEW_MODE.md");

    expect(security).toContain("PRIVATE_PREVIEW_MODE.md");
    expect(guide).toContain("src/lib/private-preview-mode.ts");
    expect(guide).toContain("PREVIEW_PASSCODE");
    expect(guide).toContain("safePreviewReturnTo");
    expect(guide).toContain("src/proxy.ts");
    expect(guide).toMatch(/setting\s+`PREVIEW_PASSCODE` alone has \*\*no effect\*\*/i);
  });
});
