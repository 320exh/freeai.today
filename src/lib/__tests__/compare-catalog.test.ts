import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CompareClient } from "@/components/CompareClient";
import { getCompareCatalog } from "@/lib/compare";
import { parseCompareIds } from "@/lib/compare-selection";
import { getDb, resetDb } from "@/lib/db";
import { seedDatabase } from "@/lib/seed";

const compareSearchMock = vi.hoisted(() => ({ value: "" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(compareSearchMock.value),
}));

const db = getDb();

describe("compare catalog", () => {
  beforeEach(() => {
    compareSearchMock.value = "";
    resetDb();
    seedDatabase();

    const provider = db.prepare("SELECT id FROM providers LIMIT 1").get() as { id: string };
    const insertModel = db.prepare("INSERT INTO models (id, name, provider_id) VALUES (?, ?, ?)");
    const insertAvailability = db.prepare(
      "INSERT INTO availability (id, model_id, provider_id, access_type, status) VALUES (?, ?, ?, 'free_tier', 'available')",
    );

    for (let index = 0; index < 60; index++) {
      const modelId = `compare-catalog-over-50-${index}`;
      insertModel.run(modelId, `Compare catalog overflow model ${index}`, provider.id);
      insertAvailability.run(`${modelId}__${provider.id}`, modelId, provider.id);
    }
  });

  it("passes every free model beyond the API's default 50 into selectable picker buttons", () => {
    const { models, total } = getCompareCatalog();
    const html = renderToStaticMarkup(
      createElement(CompareClient, { models, totalModels: total }),
    );

    expect(total).toBeGreaterThan(50);
    expect(models).toHaveLength(total);
    expect(html).toContain(`${total} of ${total} free models loaded`);
    expect(html).toContain("Compare catalog overflow model 59");
    expect((html.match(/aria-pressed="false"/g) ?? [])).toHaveLength(total);
  });

  it("resolves URL IDs against the catalog, deduplicates, and caps at six", () => {
    const { models } = getCompareCatalog();
    const ids = models.slice(0, 7).map((model) => model.id);

    expect(
      parseCompareIds(
        `${ids[1]},unknown-model,${ids[0]},${ids[1]},${ids[2]},${ids[3]},${ids[4]},${ids[5]},${ids[6]}`,
        models,
      ),
    ).toEqual([ids[1], ids[0], ...ids.slice(2, 6)]);
  });

  it("preselects valid IDs from the query and drops unknown or over-limit IDs", () => {
    const { models, total } = getCompareCatalog();
    const ids = models.slice(0, 7).map((model) => model.id);
    compareSearchMock.value = `ids=${encodeURIComponent(`${ids[0]},missing,${ids[1]},${ids[2]},${ids[3]},${ids[4]},${ids[5]},${ids[6]}`)}`;

    const html = renderToStaticMarkup(
      createElement(CompareClient, { models, totalModels: total }),
    );

    expect((html.match(/aria-pressed="true"/g) ?? [])).toHaveLength(6);
    expect((html.match(/aria-pressed="false"/g) ?? [])).toHaveLength(total - 6);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("6 of 6 selected");
  });
});
