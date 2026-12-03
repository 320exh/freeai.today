import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, resetDb } from "@/lib/db";
import { seedDatabase } from "@/lib/seed";
import { getFreeModels } from "@/lib/queries";

const authState = vi.hoisted(() => ({
  authorization: "Basic YWRtaW46dGVzdC1wYXNzd29yZA==",
}));

vi.mock("next/headers", () => ({
  headers: () => new Map(authState.authorization ? [["authorization", authState.authorization]] : []),
}));

import { adminRevertVerification } from "@/lib/actions";

const db = getDb();

beforeEach(() => {
  authState.authorization = "Basic YWRtaW46dGVzdC1wYXNzd29yZA==";
  resetDb();
  seedDatabase();
});

function addRevertFixture(historyId: string) {
  const model = getFreeModels()[0];
  const availabilityId = model.routes[0].availability.id;
  const route = db.prepare("SELECT model_id, provider_id FROM availability WHERE id = ?")
    .get(availabilityId) as { model_id: string; provider_id: string };

  db.prepare(
    `UPDATE availability
        SET status = 'unavailable', verification_confidence = 'verified'
      WHERE id = ?`,
  ).run(availabilityId);
  db.prepare(
    `INSERT INTO verification_history
      (id, availability_id, model_id, provider_id, verified_by, verified_at,
       previous_confidence, previous_status, new_confidence, new_status, notes)
     VALUES (?, ?, ?, ?, 'prior-admin', '2026-12-01',
       'likely', 'available', 'verified', 'unavailable', 'fixture history')`,
  ).run(historyId, availabilityId, route.model_id, route.provider_id);

  return { availabilityId, modelId: route.model_id, providerId: route.provider_id };
}

function rows(table: "verification_history" | "change_history"): Record<string, unknown>[] {
  return db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[];
}

describe("adminRevertVerification", () => {
  it("appends restoring verification and change rows without changing existing history", async () => {
    const { availabilityId } = addRevertFixture("revert-fixture");
    const originalVerificationHistory = rows("verification_history");
    const originalChangeHistory = rows("change_history");

    const result = await adminRevertVerification({
      historyId: "revert-fixture",
      confirmed: true,
    });

    expect(result).toEqual({ ok: true });
    const live = db.prepare(
      "SELECT status, verification_confidence FROM availability WHERE id = ?",
    ).get(availabilityId) as { status: string; verification_confidence: string };
    expect(live).toEqual({ status: "available", verification_confidence: "likely" });

    const verificationHistory = rows("verification_history");
    const changeHistory = rows("change_history");
    expect(verificationHistory).toHaveLength(originalVerificationHistory.length + 1);
    expect(changeHistory).toHaveLength(originalChangeHistory.length + 1);

    const afterVerificationById = new Map(verificationHistory.map((entry) => [entry.id, entry]));
    for (const entry of originalVerificationHistory) {
      expect(afterVerificationById.get(entry.id)).toEqual(entry);
    }
    const appendedVerification = verificationHistory.find(
      (entry) => !originalVerificationHistory.some((original) => original.id === entry.id),
    );
    expect(appendedVerification).toMatchObject({
      availability_id: availabilityId,
      verified_by: "admin",
      previous_confidence: "verified",
      previous_status: "unavailable",
      new_confidence: "likely",
      new_status: "available",
    });
    expect(appendedVerification?.notes).toContain("revert-fixture");

    const afterChangeById = new Map(changeHistory.map((entry) => [entry.id, entry]));
    for (const entry of originalChangeHistory) {
      expect(afterChangeById.get(entry.id)).toEqual(entry);
    }
    expect(changeHistory.find((entry) => !originalChangeHistory.some((original) => original.id === entry.id)))
      .toMatchObject({
        entity_id: availabilityId,
        field_changed: "verification_reverted",
        old_value: "verified/unavailable",
        new_value: "likely/available",
        change_source: "admin_revert",
        verified_by: "admin",
      });
  });

  it("requires explicit confirmation and rejects stale history without writing", async () => {
    const { availabilityId } = addRevertFixture("stale-revert-fixture");
    const beforeVerificationHistory = rows("verification_history");
    const beforeChangeHistory = rows("change_history");

    expect(await adminRevertVerification({ historyId: "stale-revert-fixture" }))
      .toEqual({ error: "Confirmation is required" });

    db.prepare("UPDATE availability SET status = 'limited' WHERE id = ?").run(availabilityId);
    expect(await adminRevertVerification({
      historyId: "stale-revert-fixture",
      confirmed: true,
    })).toEqual({
      error: "Availability changed after this verification; refresh history before reverting",
    });

    expect(rows("verification_history")).toEqual(beforeVerificationHistory);
    expect(rows("change_history")).toEqual(beforeChangeHistory);
  });

  it("requires admin authentication and makes no writes when unauthorized", async () => {
    addRevertFixture("unauthorized-revert-fixture");
    const beforeVerificationHistory = rows("verification_history");
    const beforeChangeHistory = rows("change_history");
    authState.authorization = "";

    await expect(adminRevertVerification({
      historyId: "unauthorized-revert-fixture",
      confirmed: true,
    })).rejects.toThrow("UNAUTHORIZED");

    expect(rows("verification_history")).toEqual(beforeVerificationHistory);
    expect(rows("change_history")).toEqual(beforeChangeHistory);
  });
});
