import { afterEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  authorization: "Basic YWRtaW46dGVzdC1wYXNzd29yZA==",
}));

vi.mock("next/headers", () => ({
  headers: () => ({
    get: (name: string) =>
      name.toLowerCase() === "authorization" ? authState.authorization : null,
  }),
}));

import { adminVerifyHarnessCompat } from "@/lib/actions";
import { getDb } from "@/lib/db";
import { getHarnessVerificationQueue } from "@/lib/queries";

const db = getDb();
const testSourceUrl = "https://docs.example.test/harness-compatibility";

type CompatibilityRow = {
  id: string;
  model_id: string;
  harness_id: string;
  verification_confidence: string;
  data_origin: string;
  last_verified_at: string | null;
  source_url: string | null;
};

let original: CompatibilityRow | undefined;

afterEach(() => {
  if (original) {
    db.prepare(`
      UPDATE model_harness_compatibility
         SET verification_confidence = ?,
             data_origin = ?,
             last_verified_at = ?,
             source_url = ?
       WHERE id = ?
    `).run(
      original.verification_confidence,
      original.data_origin,
      original.last_verified_at,
      original.source_url,
      original.id,
    );
    db.prepare(`
      DELETE FROM change_history
       WHERE entity_type = 'harness_compatibility'
         AND entity_id = ?
         AND source_url = ?
    `).run(original.id, testSourceUrl);
    original = undefined;
  }
  authState.authorization = "Basic YWRtaW46dGVzdC1wYXNzd29yZA==";
});

describe("admin harness compatibility verification", () => {
  it("requires admin credentials before changing compatibility records", async () => {
    const compat = getHarnessVerificationQueue()[0];
    if (!compat) throw new Error("The seeded database has no harness compatibility fixture.");
    const before = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    authState.authorization = "";

    await expect(adminVerifyHarnessCompat({
      id: compat.id,
      sourceUrl: testSourceUrl,
    })).rejects.toThrow("UNAUTHORIZED");

    const after = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    expect(after).toEqual(before);
  });

  it("updates provenance and appends old/new values with the authenticated actor", async () => {
    const compat = getHarnessVerificationQueue()[0];
    if (!compat) throw new Error("The seeded database has no harness compatibility fixture.");
    original = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    const previousHistoryCount = Number((db.prepare(`
      SELECT COUNT(*) AS count
        FROM change_history
       WHERE entity_type = 'harness_compatibility' AND entity_id = ?
    `).get(compat.id) as { count: number }).count);

    await expect(adminVerifyHarnessCompat({
      id: compat.id,
      sourceUrl: testSourceUrl,
    })).resolves.toEqual({ ok: true });

    const updated = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    expect(updated.verification_confidence).toBe("verified");
    expect(updated.data_origin).toBe("production");
    expect(updated.last_verified_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(updated.source_url).toBe(testSourceUrl);
    expect(getHarnessVerificationQueue().some((item) => item.id === compat.id)).toBe(false);

    const history = db.prepare(`
      SELECT *
        FROM change_history
       WHERE entity_type = 'harness_compatibility'
         AND entity_id = ?
         AND source_url = ?
       ORDER BY rowid DESC
       LIMIT 1
    `).get(compat.id, testSourceUrl) as {
      field_changed: string;
      old_value: string;
      new_value: string;
      verified_by: string;
      change_source: string;
      source_url: string;
    } | undefined;
    expect(history).toBeDefined();
    expect(history?.field_changed).toBe("verification");
    expect(history?.change_source).toBe("admin_verify");
    expect(history?.verified_by).toBe("admin");
    expect(history?.source_url).toBe(testSourceUrl);
    expect(JSON.parse(history!.old_value)).toEqual({
      verificationConfidence: original.verification_confidence,
      dataOrigin: original.data_origin,
      lastVerifiedAt: original.last_verified_at,
      sourceUrl: original.source_url,
    });
    expect(JSON.parse(history!.new_value)).toEqual({
      verificationConfidence: "verified",
      dataOrigin: "production",
      lastVerifiedAt: updated.last_verified_at,
      sourceUrl: testSourceUrl,
    });
    const currentHistoryCount = Number((db.prepare(`
      SELECT COUNT(*) AS count
        FROM change_history
       WHERE entity_type = 'harness_compatibility' AND entity_id = ?
    `).get(compat.id) as { count: number }).count);
    expect(currentHistoryCount).toBe(previousHistoryCount + 1);
  });

  it("rejects an invalid source URL without modifying the row or adding history", async () => {
    const compat = getHarnessVerificationQueue()[0];
    if (!compat) throw new Error("The seeded database has no harness compatibility fixture.");
    const before = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    const previousHistoryCount = Number((db.prepare(`
      SELECT COUNT(*) AS count
        FROM change_history
       WHERE entity_type = 'harness_compatibility' AND entity_id = ?
    `).get(compat.id) as { count: number }).count);

    await expect(adminVerifyHarnessCompat({
      id: compat.id,
      sourceUrl: "javascript:alert(1)",
    })).resolves.toEqual({ error: "A valid HTTP(S) source URL is required" });

    const after = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(compat.id) as CompatibilityRow;
    const currentHistoryCount = Number((db.prepare(`
      SELECT COUNT(*) AS count
        FROM change_history
       WHERE entity_type = 'harness_compatibility' AND entity_id = ?
    `).get(compat.id) as { count: number }).count);
    expect(after).toEqual(before);
    expect(currentHistoryCount).toBe(previousHistoryCount);
  });
});
