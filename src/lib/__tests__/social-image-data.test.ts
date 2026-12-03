import { describe, expect, it } from "vitest";
import { getFreeModels } from "@/lib/queries";
import { getModelSocialImageData } from "@/lib/social-image-data";

describe("model social image data", () => {
  it("uses the best-route freshness label and does not call seed data verified", () => {
    const model = getFreeModels().find((candidate) => candidate.dataQuality === "seed");
    if (!model) throw new Error("Expected a seeded model fixture.");

    const image = getModelSocialImageData(model.id);

    expect(image.entityType).toBe("AI Model");
    expect(image.title).toBe(model.name);
    expect(image.detail).toContain("Best-route freshness");
    expect(image.detail).toContain("Seed / Demo");
    expect(image.detail).not.toMatch(/\bverified\b/i);
  });
});
