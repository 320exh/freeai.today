import { describe, it, expect, vi } from "vitest";
import { getFreeModels, getModelView, getVerificationHistory, getAllModels, getAllProviders } from "@/lib/queries";
import { getDb } from "@/lib/db";

// Mock next/headers to provide a valid auth header for requireAdmin()
// Using synchronous mock like verification.test.ts
vi.mock("next/headers", () => ({
  headers: () => new Map([["authorization", "Basic YWRtaW46dGVzdC1wYXNzd29yZA=="]]), // admin:test-password
}));

vi.mock("@/lib/collectors/run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collectors/run")>();
  return {
    ...actual,
    runOpenRouterCollector: vi.fn().mockResolvedValue({ status: "success" }),
  };
});

import { markVerified, adminVerifyRoute, addAvailability, reportChange, adminRunCollector } from "@/lib/actions";
import { runOpenRouterCollector } from "@/lib/collectors/run";

function requiredRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new Error("Expected a change-history row");
  return row;
}

describe("server action authorization", () => {
  it("markVerified uses authenticated username as verified_by", async () => {
    const model = getFreeModels()[0];
    const view = getModelView(model.id)!;
    const route = view.routes[0];
    const before = getVerificationHistory(route.availability.id).length;

    await markVerified({
      id: route.availability.id,
    });

    const after = getVerificationHistory(route.availability.id);
    expect(after.length).toBe(before + 1);
    const latest = after[after.length - 1];
    expect(latest.verifiedBy).toBe("admin");
    expect(latest.newConfidence).toBe("verified");
  });

  it("adminVerifyRoute uses authenticated username as verified_by", async () => {
    const model = getFreeModels()[0];
    const view = getModelView(model.id)!;
    const route = view.routes[0];
    const before = getVerificationHistory(route.availability.id).length;

    await adminVerifyRoute({
      id: route.availability.id,
      status: "available",
      accessType: route.availability.accessType,
      confidence: "verified",
    });

    const after = getVerificationHistory(route.availability.id);
    expect(after.length).toBe(before + 1);
    const latest = after[after.length - 1];
    expect(latest.verifiedBy).toBe("admin");
  });

  it("addAvailability uses authenticated username as verified_by in change_history", async () => {
    const models = getAllModels();
    const providers = getAllProviders();
    const modelId = models[0].id;
    const providerId = providers[0].id;
    const id = `${modelId}__${providerId}`;

    // Clean up if exists
    const db = getDb();
    db.prepare("DELETE FROM availability WHERE id = ?").run(id);
    db.prepare("DELETE FROM change_history WHERE entity_id = ?").run(id);

    await addAvailability({
      modelId,
      providerId,
      accessType: "free_tier",
      status: "available",
      sourceUrl: "https://example.com/source",
    });

    const change = requiredRow(db.prepare("SELECT * FROM change_history WHERE entity_id = ? ORDER BY detected_at DESC LIMIT 1").get(id));
    expect(change.verified_by).toBe("admin");
    expect(change.change_source).toBe("admin_add");
  });

  it("reportChange uses authenticated username as verified_by in change_history", async () => {
    const model = getFreeModels()[0];
    const view = getModelView(model.id)!;
    const route = view.routes[0];
    const entityId = route.availability.id;

    const db = getDb();
    db.prepare("DELETE FROM change_history WHERE entity_id = ?").run(entityId);

    await reportChange({
      entityType: "availability",
      entityId,
      fieldChanged: "status_change",
      newValue: "available",
      notes: "test report",
    });

    const change = requiredRow(db.prepare("SELECT * FROM change_history WHERE entity_id = ? ORDER BY detected_at DESC LIMIT 1").get(entityId));
    expect(change.verified_by).toBe("admin");
    expect(change.change_source).toBe("user_report");
  });

  it("adminRunCollector requires authentication", async () => {
    // Mock the collector call so this auth test never contacts OpenRouter.
    const result = await adminRunCollector({
      collectorId: "openrouter",
      dryRun: true,
    });
    expect(result).toHaveProperty("ok");
    expect(runOpenRouterCollector).toHaveBeenCalledWith({ dryRun: true });
  });
});
