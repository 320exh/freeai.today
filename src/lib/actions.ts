"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getDb, withTransaction } from "./db";
import { getAvailability } from "./queries";
import { invalidateRouteCache } from "./intelligence";
import { runOpenRouterCollector, runGeminiCollector, runGroqCollector, runSambaNovaCollector, type CollectorRunReport } from "./collectors/run";
import { verifyBasicAuth } from "./auth";
import type { AvailabilityStatus, VerificationConfidence } from "./types";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function requireAdmin(): Promise<string> {
  const authHeader = (await headers()).get("authorization");
  const username = await verifyBasicAuth(authHeader);
  if (!username) {
    throw new Error("UNAUTHORIZED");
  }
  return username;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function str(v: unknown): string {
  return (v == null ? "" : String(v)).trim();
}
function num(v: unknown): number | null {
  if (v == null || String(v).trim() === "") return null;
  const n = Number(String(v));
  return Number.isFinite(n) ? n : null;
}
function bool(v: unknown): boolean {
  return v === true || v === "on" || v === "1" || v === "true";
}

interface AvailabilityActionRow {
  model_id: string;
  provider_id: string;
  status: string;
  access_type: string;
  verification_confidence: string;
  requires_payment_method: boolean;
  payment_requirement_known: boolean;
  free_quota_value: number | null;
  free_quota_unit: string | null;
  free_quota_period: string | null;
  expires_at: string | null;
  source_url: string | null;
  source_title: string | null;
}

function readAvailabilityRow(id: string): AvailabilityActionRow | undefined {
  const row = getDb().prepare("SELECT * FROM availability WHERE id = ?").get(id);
  if (!row) return undefined;
  const readText = (key: string): string => {
    const value = row[key];
    return typeof value === "string" ? value : value == null ? "" : String(value);
  };
  const readNullableText = (key: string): string | null => {
    const value = row[key];
    return value == null ? null : typeof value === "string" ? value : String(value);
  };
  const readNullableNumber = (key: string): number | null => {
    const value = row[key];
    if (value == null) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  const isSet = (key: string): boolean => row[key] === 1 || row[key] === BigInt(1);

  return {
    model_id: readText("model_id"),
    provider_id: readText("provider_id"),
    status: readText("status"),
    access_type: readText("access_type"),
    verification_confidence: readText("verification_confidence"),
    requires_payment_method: isSet("requires_payment_method"),
    payment_requirement_known: isSet("payment_requirement_known"),
    free_quota_value: readNullableNumber("free_quota_value"),
    free_quota_unit: readNullableText("free_quota_unit"),
    free_quota_period: readNullableText("free_quota_period"),
    expires_at: readNullableText("expires_at"),
    source_url: readNullableText("source_url"),
    source_title: readNullableText("source_title"),
  };
}

// Server actions accept either a real FormData (from <form action>) or a plain
// object (from collectors / tests). Normalize both into one shape.
function toFields(formData: FormData | Record<string, unknown>): Record<string, unknown> {
  if (formData instanceof FormData) return Object.fromEntries(formData.entries());
  return formData ?? {};
}

// revalidatePath requires an active request store; in tests / collectors there is
// none, so swallow the error rather than crash the mutation.
function safeRevalidate(path: string) {
  try {
    revalidatePath(path);
  } catch {
    /* no-op outside a request context */
  }
}

/**
 * NOTE: These are server actions, not authenticated endpoints. Real admin
 * authentication is intentionally NOT implemented yet (see ADMIN_SECURITY in
 * CONTRIBUTING.md / DATA_VERIFICATION.md). When it is, gate every mutating
 * action behind `requireAdmin()` — the database and action signatures already
 * support a `verifiedBy` actor, so no schema rewrite is required.
 */

function recordChange(params: {
  entityType: string;
  entityId: string;
  fieldChanged: string;
  oldValue?: string | null;
  newValue?: string | null;
  changeSource?: string;
  sourceUrl?: string | null;
  notes?: string | null;
  verifiedBy?: string | null;
}) {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO change_history
     (id, entity_type, entity_id, field_changed, old_value, new_value, change_source, source_url, detected_at, verified_at, verified_by, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid("chg"),
    params.entityType,
    params.entityId,
    params.fieldChanged,
    params.oldValue ?? null,
    params.newValue ?? null,
    params.changeSource ?? "manual",
    params.sourceUrl ?? null,
    today(),
    params.verifiedBy ? today() : null,
    params.verifiedBy ?? null,
    params.notes ?? null
  );
}

function appendVerificationHistory(params: {
  availabilityId: string;
  modelId: string | null;
  providerId: string | null;
  verifiedBy: string | null;
  previousConfidence: string | null;
  previousStatus: string | null;
  newConfidence: string | null;
  newStatus: string | null;
  sourceIds?: string | null;
  notes?: string | null;
}) {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO verification_history
     (id, availability_id, model_id, provider_id, verified_by, verified_at, previous_confidence, previous_status, new_confidence, new_status, source_ids, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid("vh"),
    params.availabilityId,
    params.modelId,
    params.providerId,
    params.verifiedBy ?? null,
    today(),
    params.previousConfidence,
    params.previousStatus,
    params.newConfidence,
    params.newStatus,
    params.sourceIds ?? null,
    params.notes ?? null
  );
}

function getLinkedSourceIds(db: ReturnType<typeof getDb>, availabilityId: string): string[] {
  return db
    .prepare("SELECT source_id FROM availability_sources WHERE availability_id = ?")
    .all(availabilityId)
    .flatMap((row) => typeof row.source_id === "string" ? [row.source_id] : []);
}

export async function markVerified(formData: FormData | Record<string, unknown>) {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const availabilityId = str(fields["id"]);
  if (!availabilityId) return;
  const row = readAvailabilityRow(availabilityId);
  if (!row) return;
  const db = getDb();

  const prevConfidence = row.verification_confidence;
  const prevStatus = row.status;
  const newStatus = prevStatus === "unavailable" ? "available" : prevStatus;
  const notes = "Administratively verified against linked source(s).";

  withTransaction(() => {
    const sourceIds = getLinkedSourceIds(db, availabilityId);
    // Append provenance before changing the current route, in the same
    // transaction so the audit and mutation commit or roll back together.
    appendVerificationHistory({
      availabilityId,
      modelId: row.model_id,
      providerId: row.provider_id,
      verifiedBy,
      previousConfidence: prevConfidence,
      previousStatus: prevStatus,
      newConfidence: "verified",
      newStatus,
      sourceIds: sourceIds.length ? JSON.stringify(sourceIds) : null,
      notes,
    });
    recordChange({
      entityType: "availability",
      entityId: availabilityId,
      fieldChanged: "verification",
      oldValue: `${prevConfidence}/${prevStatus}`,
      newValue: `verified/${newStatus}`,
      changeSource: "admin_verify",
      sourceUrl: row.source_url,
      verifiedBy,
      notes,
    });

    db.prepare(
      `UPDATE availability
       SET last_verified_at = ?, verification_confidence = 'verified', verification_method = 'manual',
           data_origin = 'production', status = ?, verified_by = ?
       WHERE id = ?`
    ).run(today(), newStatus, verifiedBy, availabilityId);
  });

  invalidateRouteCache();
  safeRevalidate("/admin");
  safeRevalidate("/models");
  safeRevalidate(`/models/${row.model_id}`);
}

// Full admin verification of a single availability route: status, limits, confidence, source, notes.
export async function adminVerifyRoute(formData: FormData | Record<string, unknown>) {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const availabilityId = str(fields["id"]);
  if (!availabilityId) return { error: "Missing availability id" };
  const row = readAvailabilityRow(availabilityId);
  if (!row) return { error: "Availability not found" };
  const db = getDb();

  const status = str(fields["status"]) || row.status;
  const accessType = str(fields["accessType"]) || row.access_type;
  const confidence = str(fields["confidence"]) || "verified";
  const requiresPaymentMethod = fields["requiresPaymentMethod"] !== undefined
    ? bool(fields["requiresPaymentMethod"])
    : row.requires_payment_method;
  const paymentRequirementKnown = fields["paymentRequirementKnown"] !== undefined
    ? bool(fields["paymentRequirementKnown"])
    : fields["requiresPaymentMethod"] !== undefined && requiresPaymentMethod
      ? true
      : row.payment_requirement_known;
  const freeQuotaValue = str(fields["freeQuotaValue"]) ? num(fields["freeQuotaValue"]) : row.free_quota_value;
  const freeQuotaUnit = str(fields["freeQuotaUnit"]) || row.free_quota_unit;
  const freeQuotaPeriod = str(fields["freeQuotaPeriod"]) || row.free_quota_period;
  const sourceUrl = str(fields["sourceUrl"]) || row.source_url;
  const sourceTitle = str(fields["sourceTitle"]) || row.source_title;
  const notes = str(fields["notes"]) || null;
  const expiresAt = str(fields["expiresAt"]) || row.expires_at;

  const changes: string[] = [];
  if (status !== row.status) changes.push(`status: ${row.status} -> ${status}`);
  if (accessType !== row.access_type) changes.push(`access: ${row.access_type} -> ${accessType}`);
  if (confidence !== row.verification_confidence) changes.push(`confidence: ${row.verification_confidence} -> ${confidence}`);
  if (requiresPaymentMethod !== row.requires_payment_method) changes.push(`card: ${row.requires_payment_method} -> ${requiresPaymentMethod}`);
  if (paymentRequirementKnown !== row.payment_requirement_known) changes.push(`cardKnown: ${row.payment_requirement_known} -> ${paymentRequirementKnown}`);

  withTransaction(() => {
    const linkedSourceIds = getLinkedSourceIds(db, availabilityId);
    let sourceId: string | null = null;
    if (sourceUrl) {
      const existingSource = db.prepare("SELECT id FROM sources WHERE url = ?").get(sourceUrl);
      sourceId = typeof existingSource?.id === "string" ? existingSource.id : uid("src");
    }
    const sourceIds = [...new Set([
      ...linkedSourceIds,
      ...(sourceId ? [sourceId] : []),
    ])];
    const historyNotes = notes || (changes.length ? changes.join("; ") : "Re-verified (no field changes).");
    const changeNotes = [
      changes.length ? changes.join("; ") : "Re-verified (no field changes).",
      notes,
    ].filter(Boolean).join("; ");

    // Audit first, then mutate the route and its source links. The transaction
    // prevents either the audit or the route update from committing alone.
    appendVerificationHistory({
      availabilityId,
      modelId: row.model_id,
      providerId: row.provider_id,
      verifiedBy,
      previousConfidence: row.verification_confidence,
      previousStatus: row.status,
      newConfidence: confidence,
      newStatus: status,
      sourceIds: sourceIds.length ? JSON.stringify(sourceIds) : null,
      notes: historyNotes,
    });

    recordChange({
      entityType: "availability",
      entityId: availabilityId,
      fieldChanged: "verification",
      oldValue: `${row.verification_confidence}/${row.status}`,
      newValue: `${confidence}/${status}`,
      changeSource: "admin_verify",
      sourceUrl: sourceUrl || null,
      verifiedBy,
      notes: changeNotes,
    });

    db.prepare(
      `UPDATE availability
        SET status = ?, access_type = ?, verification_confidence = ?, requires_payment_method = ?, payment_requirement_known = ?,
            free_quota_value = ?, free_quota_unit = ?, free_quota_period = ?, source_url = ?,
            source_title = ?, verification_notes = ?, expires_at = ?, last_verified_at = ?,
            verification_method = 'manual', data_origin = 'production', verified_by = ?
        WHERE id = ?`
      ).run(
        status, accessType, confidence, requiresPaymentMethod ? 1 : 0, paymentRequirementKnown ? 1 : 0, freeQuotaValue, freeQuotaUnit, freeQuotaPeriod,
        sourceUrl || null, sourceTitle || null, notes || null, expiresAt || null, today(), verifiedBy, availabilityId
      );

    // Link any newly supplied source URL as a source for this availability.
    if (sourceUrl && sourceId) {
      db.prepare(
        `INSERT OR IGNORE INTO sources (id, url, title, source_type, provider_id, availability_id, date_discovered, date_last_checked, is_verified, reliability, last_checked_at)
         VALUES (?, ?, ?, 'official_docs', ?, ?, ?, ?, 1, 'verified', ?)`
      ).run(sourceId, sourceUrl, sourceTitle || sourceUrl, row.provider_id, availabilityId, today(), today(), today());
      db.prepare("INSERT OR IGNORE INTO availability_sources (availability_id, source_id, role) VALUES (?, ?, 'evidence')").run(availabilityId, sourceId);
    }
  });

  invalidateRouteCache();
  safeRevalidate("/admin");
  safeRevalidate("/models");
  safeRevalidate(`/models/${row.model_id}`);
  safeRevalidate(`/providers/${row.provider_id}`);
  return { ok: true };
}

const VALID_AVAILABILITY_STATUSES: AvailabilityStatus[] = [
  "available", "limited", "degraded", "unavailable", "unknown", "temporarily_free",
];
const VALID_VERIFICATION_CONFIDENCE: VerificationConfidence[] = [
  "verified", "likely", "unverified", "stale",
];

function isAvailabilityStatus(value: string | null): value is AvailabilityStatus {
  return value !== null && VALID_AVAILABILITY_STATUSES.includes(value as AvailabilityStatus);
}

function isVerificationConfidence(value: string | null): value is VerificationConfidence {
  return value !== null && VALID_VERIFICATION_CONFIDENCE.includes(value as VerificationConfidence);
}

/**
 * Append a new verification restoring the status and confidence from an earlier
 * entry. The original verification and change-history rows are never modified.
 */
export async function adminRevertVerification(
  formData: FormData | Record<string, unknown>,
): Promise<{ ok: true } | { error: string }> {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const historyId = str(fields["historyId"]);
  if (!historyId) return { error: "Missing verification history id" };
  if (!bool(fields["confirmed"])) return { error: "Confirmation is required" };

  const db = getDb();
  const result = withTransaction(() => {
    const history = db.prepare(
      `SELECT id, availability_id, model_id, provider_id,
              previous_confidence, previous_status, new_confidence, new_status
         FROM verification_history
        WHERE id = ?`,
    ).get(historyId) as {
      id: string;
      availability_id: string;
      model_id: string | null;
      provider_id: string | null;
      previous_confidence: string | null;
      previous_status: string | null;
      new_confidence: string | null;
      new_status: string | null;
    } | undefined;
    if (!history) return { error: "Verification history entry not found" } as const;

    if (
      !isAvailabilityStatus(history.previous_status) ||
      !isAvailabilityStatus(history.new_status) ||
      !isVerificationConfidence(history.previous_confidence) ||
      !isVerificationConfidence(history.new_confidence)
    ) {
      return { error: "This history entry does not contain a complete status and confidence snapshot" } as const;
    }
    if (
      history.previous_status === history.new_status &&
      history.previous_confidence === history.new_confidence
    ) {
      return { error: "This history entry has no status or confidence change to revert" } as const;
    }

    const current = readAvailabilityRow(history.availability_id);
    if (!current) return { error: "Availability route not found" } as const;
    if (
      current.status !== history.new_status ||
      current.verification_confidence !== history.new_confidence
    ) {
      return { error: "Availability changed after this verification; refresh history before reverting" } as const;
    }

    db.prepare(
      `UPDATE availability
          SET status = ?, verification_confidence = ?, last_verified_at = ?,
              verification_method = 'manual', data_origin = 'production', verified_by = ?
        WHERE id = ?`,
    ).run(
      history.previous_status,
      history.previous_confidence,
      today(),
      verifiedBy,
      history.availability_id,
    );

    appendVerificationHistory({
      availabilityId: history.availability_id,
      modelId: history.model_id,
      providerId: history.provider_id,
      verifiedBy,
      previousConfidence: current.verification_confidence,
      previousStatus: current.status,
      newConfidence: history.previous_confidence,
      newStatus: history.previous_status,
      notes: `Restored values from verification ${history.id}; original history retained.`,
    });
    recordChange({
      entityType: "availability",
      entityId: history.availability_id,
      fieldChanged: "verification_reverted",
      oldValue: `${current.verification_confidence}/${current.status}`,
      newValue: `${history.previous_confidence}/${history.previous_status}`,
      changeSource: "admin_revert",
      sourceUrl: current.source_url,
      verifiedBy,
      notes: `Appended a restoration of verification ${history.id}; no history rows were edited or deleted.`,
    });

    return {
      ok: true as const,
      modelId: history.model_id,
      providerId: history.provider_id,
    };
  });

  if ("error" in result) return result;

  invalidateRouteCache();
  safeRevalidate("/admin");
  safeRevalidate("/dashboard");
  safeRevalidate("/free");
  safeRevalidate("/models");
  safeRevalidate("/providers");
  safeRevalidate("/robots.txt");
  safeRevalidate("/sitemap.xml");
  if (result.modelId) safeRevalidate(`/models/${result.modelId}`);
  if (result.providerId) safeRevalidate(`/providers/${result.providerId}`);
  return { ok: true };
}

function isHttpSourceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password;
  } catch {
    return false;
  }
}

export async function adminVerifyHarnessCompat(formData: FormData | Record<string, unknown>) {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const id = str(fields["id"]);
  if (!id) return { error: "Missing compatibility id" };

  const db = getDb();
  const suppliedSourceUrl = str(fields["sourceUrl"]);
  const result = withTransaction(() => {
    const row = db.prepare(
      "SELECT * FROM model_harness_compatibility WHERE id = ?",
    ).get(id) as {
      model_id: string;
      harness_id: string;
      verification_confidence: string | null;
      data_origin: string | null;
      last_verified_at: string | null;
      source_url: string | null;
    } | undefined;
    if (!row) return { error: "Compatibility record not found" };

    const sourceUrl = suppliedSourceUrl || str(row.source_url);
    if (!sourceUrl || !isHttpSourceUrl(sourceUrl)) {
      return { error: "A valid HTTP(S) source URL is required" };
    }

    const verifiedAt = today();
    db.prepare(
      `UPDATE model_harness_compatibility
          SET verification_confidence = 'verified',
              last_verified_at = ?,
              source_url = ?,
              data_origin = 'production'
        WHERE id = ?`,
    ).run(verifiedAt, sourceUrl, id);

    recordChange({
      entityType: "harness_compatibility",
      entityId: id,
      fieldChanged: "verification",
      oldValue: JSON.stringify({
        verificationConfidence: row.verification_confidence ?? "unverified",
        dataOrigin: row.data_origin ?? "seed",
        lastVerifiedAt: row.last_verified_at ?? null,
        sourceUrl: row.source_url ?? null,
      }),
      newValue: JSON.stringify({
        verificationConfidence: "verified",
        dataOrigin: "production",
        lastVerifiedAt: verifiedAt,
        sourceUrl,
      }),
      changeSource: "admin_verify",
      sourceUrl,
      verifiedBy,
      notes: "Administratively verified harness compatibility against the linked source.",
    });

    return {
      ok: true as const,
      modelId: row.model_id as string,
      harnessId: row.harness_id as string,
    };
  });

  if ("error" in result) return result;
  safeRevalidate("/admin");
  safeRevalidate(`/models/${encodeURIComponent(result.modelId)}`);
  safeRevalidate(`/harnesses/${encodeURIComponent(result.harnessId)}`);
  safeRevalidate("/robots.txt");
  safeRevalidate("/sitemap.xml");
  return { ok: true };
}

export async function addAvailability(formData: FormData | Record<string, unknown>) {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const modelId = str(fields["modelId"]);
  const providerId = str(fields["providerId"]);
  if (!modelId || !providerId) return;
  const accessType = str(fields["accessType"]) || "free_with_limits";
  const status = str(fields["status"]) || "available";
  const freeQuotaValue = num(fields["freeQuotaValue"]);
  const freeQuotaUnit = str(fields["freeQuotaUnit"]) || null;
  const freeQuotaPeriod = str(fields["freeQuotaPeriod"]) || null;
  const requiresPaymentMethod = bool(fields["requiresPaymentMethod"]);
  const paymentRequirementKnown = fields["paymentRequirementKnown"] !== undefined ? bool(fields["paymentRequirementKnown"]) : requiresPaymentMethod;
  const sourceUrl = str(fields["sourceUrl"]) || null;
  const id = `${modelId}__${providerId}`;
  const db = getDb();
  withTransaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO availability
       (id, model_id, provider_id, harness_id, access_type, free_quota_value, free_quota_unit, free_quota_period,
         requires_payment_method, payment_requirement_known, requires_api_key, requires_signup, status, is_active, source_url, last_verified_at,
         verification_method, verification_confidence, data_origin, verified_by)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 1, 1, ?, 1, ?, ?, 'manual', 'likely', 'production', ?)`
    ).run(id, modelId, providerId, accessType, freeQuotaValue, freeQuotaUnit, freeQuotaPeriod, requiresPaymentMethod ? 1 : 0, paymentRequirementKnown ? 1 : 0, status, sourceUrl || null, today(), verifiedBy);

    recordChange({
      entityType: "availability",
      entityId: id,
      fieldChanged: "added",
      newValue: accessType,
      changeSource: "admin_add",
      sourceUrl: sourceUrl || null,
      verifiedBy,
      notes: "Manually added free-access route.",
    });
  });

  invalidateRouteCache();
  safeRevalidate("/admin");
  safeRevalidate("/models");
  safeRevalidate(`/models/${modelId}`);
}

export async function reportChange(formData: FormData | Record<string, unknown>) {
  const verifiedBy = await requireAdmin();
  const fields = toFields(formData);
  const entityType = str(fields["entityType"]) || "availability";
  const entityId = str(fields["entityId"]);
  const fieldChanged = str(fields["fieldChanged"]) || "status_change";
  const newValue = str(fields["newValue"]);
  const notes = str(fields["notes"]);
  const sourceUrl = str(fields["sourceUrl"]) || null;
  if (!entityId || !newValue) return;

  // Capture the current value as the previous value so history is meaningful.
  let oldValue: string | null = null;
  if (entityType === "availability") {
    const a = getAvailability({}).find((x) => x.id === entityId);
    if (a) oldValue = `${a.status}/${a.accessType}`;
  }

  withTransaction(() => {
    recordChange({
      entityType,
      entityId,
      fieldChanged,
      oldValue,
      newValue,
      changeSource: "user_report",
      sourceUrl,
      verifiedBy,
      notes,
    });
  });
  safeRevalidate("/admin");
  safeRevalidate("/changes");
}

// ---------------------------------------------------------------------------
// Admin: run the OpenRouter live collector.
//
// This action is protected by requireAdmin(). CLI collector execution
// (npm run collect:openrouter / collect:gemini) bypasses this action entirely
// and calls runOpenRouterCollector / runGeminiCollector directly.
// ---------------------------------------------------------------------------

export async function adminRunCollector(formData: FormData | Record<string, unknown>): Promise<{ ok: boolean; report?: CollectorRunReport; error?: string }> {
  await requireAdmin();
  const fields = toFields(formData);
  const collectorId = str(fields["collectorId"]) || "openrouter";
  const dryRun = bool(fields["dryRun"]);
  try {
    const report = collectorId === "gemini"
      ? await runGeminiCollector({ dryRun })
      : collectorId === "groq"
        ? await runGroqCollector({ dryRun })
        : collectorId === "sambanova"
          ? await runSambaNovaCollector({ dryRun })
        : await runOpenRouterCollector({ dryRun });
    safeRevalidate("/admin");
    safeRevalidate("/models");
    safeRevalidate("/best");
    safeRevalidate("/providers");
    safeRevalidate("/changes");
    safeRevalidate("/");
    // `ok` reflects the collector's actual outcome, not just that the call
    // completed. A failed/partial run must not be reported as success.
    return { ok: report.status !== "failed", report };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
