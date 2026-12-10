import { getDb, isSeeded } from "./db";
import { seedDatabase } from "./seed";
import { getLatestCollectorFreshness } from "./collector-freshness";
import { expirationSortValue, isExpiringWithinDays } from "./expiring";
import {
  getGeminiAliasArchiveForModel,
  isArchivedGoogleGeminiAliasRoute,
} from "./gemini-alias-archive";
import type { QuickSearchEntry } from "./quick-search";
import type {
  Model,
  Provider,
  Harness,
  Availability,
  Source,
  ChangeHistory,
  HarnessCompat,
  AccessType,
  AvailabilityStatus,
  VerificationConfidence,
  DataOrigin,
  FreshnessTier,
  CollectionMode,
  ProviderCategory,
  VerificationHistory,
  AvailabilityClaimEvidence,
} from "./types";

export function ensureSeeded(): void {
  if (!isSeeded()) {
    seedDatabase();
  }
}

const FREE_STATUSES: AvailabilityStatus[] = ["available", "limited", "degraded", "temporarily_free"];

type SqlRow = Record<string, unknown>;

function text(value: unknown): string {
  if (typeof value === "string") return value;
  return value == null ? "" : String(value);
}

function nullableText(value: unknown): string | null {
  return value == null ? null : text(value);
}

function nullableNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  return typeof value === "bigint" ? Number(value) : null;
}

function numberOrZero(value: unknown): number {
  return nullableNumber(value) ?? 0;
}

function parseArr(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.filter((item): item is string => typeof item === "string");
  if (typeof v !== "string") return [];
  try {
    const p: unknown = JSON.parse(v);
    return Array.isArray(p) ? p.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function rowToModel(r: SqlRow): Model {
  return {
    id: text(r.id),
    name: text(r.name),
    providerId: text(r.provider_id),
    family: nullableText(r.family),
    version: nullableText(r.version),
    releaseDate: nullableText(r.release_date),
    contextWindow: nullableNumber(r.context_window),
    maxOutputTokens: nullableNumber(r.max_output_tokens),
    inputModalities: parseArr(r.input_modalities),
    outputModalities: parseArr(r.output_modalities),
    visionSupport: !!r.vision_support,
    toolCalling: !!r.tool_calling,
    structuredOutput: !!r.structured_output,
    reasoningSupport: !!r.reasoning_support,
    codingCapability: nullableNumber(r.coding_capability),
    isOpenSource: !!r.is_open_source,
    license: nullableText(r.license),
    officialPageUrl: nullableText(r.official_page_url),
    documentationUrl: nullableText(r.documentation_url),
    description: nullableText(r.description),
  };
}

function rowToProvider(r: SqlRow): Provider {
  return {
    id: text(r.id),
    name: text(r.name),
    category: text(r.category) as ProviderCategory,
    websiteUrl: nullableText(r.website_url),
    apiDocsUrl: nullableText(r.api_docs_url),
    pricingUrl: nullableText(r.pricing_url),
    hasFreeTier: !!r.has_free_tier,
    freeCreditsAmount: nullableNumber(r.free_credits_amount),
    freeCreditsCurrency: text(r.free_credits_currency),
    rateLimitRpm: nullableNumber(r.rate_limit_rpm),
    rateLimitTpm: nullableNumber(r.rate_limit_tpm),
    dailyRequestLimit: nullableNumber(r.daily_request_limit),
    monthlyTokenLimit: nullableNumber(r.monthly_token_limit),
    requiresPaymentMethod: r.requires_payment_method == null ? null : !!r.requires_payment_method,
    requiresSignup: !!r.requires_signup,
    geographicRestrictions: parseArr(r.geographic_restrictions),
    termsRestrictions: nullableText(r.terms_restrictions),
    status: text(r.status) as AvailabilityStatus,
    lastVerifiedAt: nullableText(r.last_verified_at),
    verificationConfidence: text(r.verification_confidence) as VerificationConfidence,
    dataOrigin: text(r.data_origin ?? "seed") as DataOrigin,
  };
}

function rowToAvailability(r: SqlRow): Availability {
  return {
    id: text(r.id),
    modelId: text(r.model_id),
    providerId: text(r.provider_id),
    harnessId: nullableText(r.harness_id),
    accessType: text(r.access_type) as AccessType,
    freeQuotaValue: nullableNumber(r.free_quota_value),
    freeQuotaUnit: nullableText(r.free_quota_unit),
    freeQuotaPeriod: nullableText(r.free_quota_period),
    rateLimitRpm: nullableNumber(r.rate_limit_rpm),
    rateLimitTpm: nullableNumber(r.rate_limit_tpm),
    dailyLimit: nullableNumber(r.daily_limit),
    monthlyLimit: nullableNumber(r.monthly_limit),
    inputPricePerMillion: nullableNumber(r.input_price_per_million),
    outputPricePerMillion: nullableNumber(r.output_price_per_million),
    currency: text(r.currency),
    requiresApiKey: !!r.requires_api_key,
    requiresPaymentMethod: !!r.requires_payment_method,
    paymentRequirementKnown: !!r.payment_requirement_known,
    requiresSignup: !!r.requires_signup,
    geographicRestrictions: parseArr(r.geographic_restrictions),
    apiFormat: nullableText(r.api_format),
    customEndpointUrl: nullableText(r.custom_endpoint_url),
    status: text(r.status) as AvailabilityStatus,
    isActive: !!r.is_active,
    sourceUrl: nullableText(r.source_url),
    sourceTitle: nullableText(r.source_title),
    sourceType: nullableText(r.source_type),
    lastVerifiedAt: nullableText(r.last_verified_at),
    verificationMethod: nullableText(r.verification_method),
    verificationConfidence: text(r.verification_confidence) as VerificationConfidence,
    verificationNotes: nullableText(r.verification_notes),
    dataOrigin: text(r.data_origin ?? "seed") as DataOrigin,
    collectionMode: text(r.collection_mode ?? "live") as CollectionMode,
    expiresAt: nullableText(r.expires_at),
    verifiedBy: nullableText(r.verified_by),
  };
}

function rowToHarness(r: SqlRow): Harness {
  return {
    id: text(r.id),
    name: text(r.name),
    websiteUrl: nullableText(r.website_url),
    documentationUrl: nullableText(r.documentation_url),
    supportsCustomOpenaiEndpoint: !!r.supports_custom_openai_endpoint,
    supportsAnthropicEndpoint: !!r.supports_anthropic_endpoint,
    supportsOpenrouterRouting: !!r.supports_openrouter_routing,
    authMethods: parseArr(r.auth_methods),
    description: nullableText(r.description),
  };
}

function rowToChange(r: SqlRow): ChangeHistory {
  return {
    id: text(r.id),
    entityType: text(r.entity_type),
    entityId: text(r.entity_id),
    fieldChanged: nullableText(r.field_changed),
    oldValue: nullableText(r.old_value),
    newValue: nullableText(r.new_value),
    changeSource: nullableText(r.change_source),
    sourceUrl: nullableText(r.source_url),
    detectedAt: text(r.detected_at),
    verifiedAt: nullableText(r.verified_at),
    verifiedBy: nullableText(r.verified_by),
    notes: nullableText(r.notes),
  };
}

function rowToSource(r: SqlRow): Source {
  return {
    id: text(r.id),
    url: text(r.url),
    title: nullableText(r.title),
    sourceType: nullableText(r.source_type),
    providerId: nullableText(r.provider_id),
    modelId: nullableText(r.model_id),
    availabilityId: nullableText(r.availability_id),
    claimSupported: nullableText(r.claim_supported),
    dateDiscovered: nullableText(r.date_discovered),
    dateLastChecked: nullableText(r.date_last_checked),
    isVerified: !!r.is_verified,
    reliability: text(r.reliability ?? "unknown") as VerificationConfidence,
    lastCheckedAt: nullableText(r.last_checked_at),
    lastChangedAt: nullableText(r.last_changed_at),
    notes: nullableText(r.notes),
  };
}

function rowToClaimEvidence(r: SqlRow, now = Date.now()): AvailabilityClaimEvidence | null {
  const observedAt = nullableText(r.observed_at);
  const ttlMs = nullableNumber(r.freshness_ttl_ms);
  const observedMs = observedAt ? Date.parse(observedAt) : Number.NaN;
  if (!observedAt || !Number.isFinite(observedMs) || ttlMs == null || ttlMs <= 0) return null;

  let value: unknown;
  try {
    value = JSON.parse(text(r.value_json));
  } catch {
    value = text(r.value_json);
  }
  const expiresAt = new Date(observedMs + ttlMs).toISOString();
  return {
    availabilityId: text(r.availability_id),
    claimKey: text(r.claim_key),
    value,
    sourceId: nullableText(r.source_id),
    sourceUrl: text(r.source_url),
    sourceTitle: nullableText(r.source_title),
    observedAt,
    freshnessTtlMs: ttlMs,
    expiresAt,
    freshness: observedMs <= now && observedMs + ttlMs > now ? "current" : "stale",
    confidence: text(r.confidence) as VerificationConfidence,
  };
}

function rowToHc(r: SqlRow): HarnessCompat {
  return {
    id: text(r.id),
    modelId: text(r.model_id),
    harnessId: text(r.harness_id),
    providerId: nullableText(r.provider_id),
    authMethod: nullableText(r.auth_method),
    requiresApiKey: !!r.requires_api_key,
    supportsDirectly: !!r.supports_directly,
    worksWithCustomEndpoint: !!r.works_with_custom_endpoint,
    worksWithOpenrouter: !!r.works_with_openrouter,
    setupDifficulty: nullableText(r.setup_difficulty),
    knownLimitations: nullableText(r.known_limitations),
    freeStatus: nullableText(r.free_status),
    lastVerifiedAt: nullableText(r.last_verified_at),
    verificationConfidence: text(r.verification_confidence) as VerificationConfidence,
    sourceUrl: nullableText(r.source_url),
    dataOrigin: text(r.data_origin ?? "seed") as DataOrigin,
  };
}

function rowToVerificationHistory(r: SqlRow): VerificationHistory {
  return {
    id: text(r.id),
    availabilityId: text(r.availability_id),
    modelId: nullableText(r.model_id),
    providerId: nullableText(r.provider_id),
    verifiedBy: nullableText(r.verified_by),
    verifiedAt: text(r.verified_at),
    previousConfidence: nullableText(r.previous_confidence) as VerificationConfidence | null,
    previousStatus: nullableText(r.previous_status) as AvailabilityStatus | null,
    newConfidence: nullableText(r.new_confidence) as VerificationConfidence | null,
    newStatus: nullableText(r.new_status) as AvailabilityStatus | null,
    sourceIds: nullableText(r.source_ids),
    notes: nullableText(r.notes),
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function getAllModels(): Model[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM models ORDER BY name").all().map(rowToModel);
}

export function getModel(id: string): Model | null {
  ensureSeeded();
  const db = getDb();
  const r = db.prepare("SELECT * FROM models WHERE id = ?").get(id);
  return r ? rowToModel(r) : null;
}

export function getAllProviders(): Provider[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM providers ORDER BY name").all().map(rowToProvider);
}

export function getProvider(id: string): Provider | null {
  ensureSeeded();
  const db = getDb();
  const r = db.prepare("SELECT * FROM providers WHERE id = ?").get(id);
  return r ? rowToProvider(r) : null;
}

export function getAllHarnesses(): Harness[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM harnesses ORDER BY name").all().map(rowToHarness);
}

/** Expose only the searchable entity names and IDs to the site-wide client search. */
export function getQuickSearchIndex(): QuickSearchEntry[] {
  ensureSeeded();
  const db = getDb();
  const activeModelIds = new Set(getAvailability({ activeOnly: true }).map((a) => a.modelId));
  const models = db.prepare("SELECT id, name, provider_id FROM models ORDER BY name").all()
    .map((row) => ({
      id: text(row.id),
      name: text(row.name),
      providerId: text(row.provider_id),
    }))
    .filter(({ id, providerId }) =>
      !getGeminiAliasArchiveForModel(id, providerId) || activeModelIds.has(id),
    )
    .map(({ id, name }) => ({ id, name }));
  const providers = db.prepare("SELECT id, name FROM providers ORDER BY name").all()
    .map((row) => ({ id: text(row.id), name: text(row.name) }));
  const harnesses = db.prepare("SELECT id, name FROM harnesses ORDER BY name").all()
    .map((row) => ({ id: text(row.id), name: text(row.name) }));

  return [
    ...models.map(({ id, name }) => ({ id, name, type: "model" as const })),
    ...providers.map(({ id, name }) => ({ id, name, type: "provider" as const })),
    ...harnesses.map(({ id, name }) => ({ id, name, type: "harness" as const })),
  ];
}

export function getHarness(id: string): Harness | null {
  ensureSeeded();
  const db = getDb();
  const r = db.prepare("SELECT * FROM harnesses WHERE id = ?").get(id);
  return r ? rowToHarness(r) : null;
}

export function getAvailability(filters: { modelId?: string; providerId?: string; harnessId?: string; activeOnly?: boolean; status?: string } = {}): Availability[] {
  ensureSeeded();
  const db = getDb();
  let sql = "SELECT * FROM availability WHERE 1=1";
  const args: string[] = [];
  if (filters.modelId) { sql += " AND model_id = ?"; args.push(filters.modelId); }
  if (filters.providerId) { sql += " AND provider_id = ?"; args.push(filters.providerId); }
  if (filters.harnessId) { sql += " AND harness_id = ?"; args.push(filters.harnessId); }
  if (filters.status) { sql += " AND status = ?"; args.push(filters.status); }
  if (filters.activeOnly) { sql += " AND is_active = 1"; }
  sql += " ORDER BY status, provider_id";
  const availability = db.prepare(sql).all(...args).map(rowToAvailability);
  return filters.activeOnly
    ? availability.filter((a) => !isArchivedGoogleGeminiAliasRoute(a))
    : availability;
}

export function getHarnessCompat(filters: { modelId?: string; harnessId?: string; providerId?: string } = {}): HarnessCompat[] {
  ensureSeeded();
  const db = getDb();
  let sql = "SELECT * FROM model_harness_compatibility WHERE 1=1";
  const args: string[] = [];
  if (filters.modelId) { sql += " AND model_id = ?"; args.push(filters.modelId); }
  if (filters.harnessId) { sql += " AND harness_id = ?"; args.push(filters.harnessId); }
  if (filters.providerId) { sql += " AND provider_id = ?"; args.push(filters.providerId); }
  return db.prepare(sql).all(...args).map(rowToHc);
}

export function getHarnessVerificationQueue(): HarnessCompat[] {
  const now = Date.now();
  const maxAgeMs = STALE_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;
  return getHarnessCompat().filter((compat) => {
    const verifiedAt = compat.lastVerifiedAt ? Date.parse(compat.lastVerifiedAt) : Number.NaN;
    return compat.dataOrigin !== "production" ||
      compat.verificationConfidence !== "verified" ||
      !Number.isFinite(verifiedAt) ||
      verifiedAt > now ||
      now - verifiedAt > maxAgeMs;
  });
}

export function getSources(filters: { providerId?: string; modelId?: string; availabilityId?: string } = {}): Source[] {
  ensureSeeded();
  const db = getDb();
  let sql = "SELECT s.* FROM sources s";
  const args: string[] = [];
  const where: string[] = [];
  if (filters.availabilityId) {
    sql += " JOIN availability_sources aus ON aus.source_id = s.id";
    where.push("aus.availability_id = ?");
    args.push(filters.availabilityId);
  }
  if (filters.providerId) { where.push("s.provider_id = ?"); args.push(filters.providerId); }
  if (filters.modelId) { where.push("s.model_id = ?"); args.push(filters.modelId); }
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY s.reliability DESC, s.title";
  return db.prepare(sql).all(...args).map(rowToSource);
}

export function getAvailabilitySources(availabilityId: string): Source[] {
  return getSources({ availabilityId });
}

export function getVerificationHistory(availabilityId: string): VerificationHistory[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM verification_history WHERE availability_id = ? ORDER BY verified_at DESC")
    .all(availabilityId).map(rowToVerificationHistory);
}

export function getRecentVerificationHistory(limit = 50): VerificationHistory[] {
  ensureSeeded();
  const db = getDb();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  return db.prepare(
    "SELECT * FROM verification_history ORDER BY verified_at DESC, id DESC LIMIT ?",
  ).all(safeLimit).map(rowToVerificationHistory);
}

export function getChanges(limit = 50): ChangeHistory[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM change_history ORDER BY detected_at DESC, id DESC LIMIT ?")
    .all(limit).map(rowToChange);
}

export interface ChangePageFilters {
  category?: string | null;
  provider?: string | null;
  model?: string | null;
}

export interface ChangePageOptions {
  limit?: number;
  offset?: number;
}

export interface ChangePageResult {
  changes: ChangeHistory[];
  /** Raw history-row count after all supplied filters. */
  total: number;
  /** Counts for each categorized result after provider/model filters, before category filtering. */
  categoryCounts: Record<string, number>;
  limit: number;
  offset: number;
}

const CLASSIFIED_CHANGES_CTE = `
  WITH normalized_changes AS (
    SELECT
      ch.*,
      LOWER(COALESCE(ch.new_value, '')) AS new_lower,
      LOWER(COALESCE(ch.old_value, '')) AS old_lower,
      CASE
        WHEN ch.entity_type = 'availability' THEN COALESCE(
          (SELECT a.model_id FROM availability a WHERE a.id = ch.entity_id),
          CASE
            WHEN instr(ch.entity_id, '__') > 0
              THEN substr(ch.entity_id, 1, instr(ch.entity_id, '__') - 1)
            ELSE ch.entity_id
          END
        )
        WHEN ch.entity_type = 'model'
          AND EXISTS (SELECT 1 FROM models m WHERE m.id = ch.entity_id)
          THEN ch.entity_id
        WHEN instr(ch.entity_id, '__') > 0
          THEN substr(ch.entity_id, 1, instr(ch.entity_id, '__') - 1)
        ELSE ch.entity_id
      END AS derived_model_id,
      CASE
        WHEN ch.entity_type = 'availability' THEN COALESCE(
          (SELECT a.provider_id FROM availability a WHERE a.id = ch.entity_id),
          CASE
            WHEN instr(ch.entity_id, '__') > 0
              THEN substr(ch.entity_id, instr(ch.entity_id, '__') + 2)
            ELSE NULL
          END
        )
        WHEN ch.entity_type = 'model'
          AND EXISTS (SELECT 1 FROM models m WHERE m.id = ch.entity_id)
          THEN (SELECT m.provider_id FROM models m WHERE m.id = ch.entity_id)
        WHEN instr(ch.entity_id, '__') > 0
          THEN substr(ch.entity_id, instr(ch.entity_id, '__') + 2)
        ELSE NULL
      END AS derived_provider_id
    FROM change_history ch
  ),
  classified_changes AS (
    SELECT
      normalized_changes.*,
      CASE
        WHEN field_changed = 'added' THEN 'became_free'
        WHEN field_changed = 'removed' THEN 'removed'
        WHEN field_changed = 'status_change'
          AND new_lower LIKE '%unavailable%'
          AND old_lower NOT LIKE '%unavailable%' THEN 'removed'
        WHEN field_changed = 'status_change'
          AND new_lower NOT LIKE '%unavailable%'
          AND old_lower LIKE '%unavailable%' THEN 'restored'
        WHEN field_changed = 'status_change'
          AND (new_lower LIKE '%free%' OR new_lower LIKE '%available%' OR new_lower LIKE '%tier%' OR new_lower LIKE '%limited%')
          AND (old_lower LIKE '%paid%' OR old_lower LIKE '%unavailable%') THEN 'became_free'
        WHEN field_changed = 'status_change'
          AND (new_lower LIKE '%paid%' OR new_lower LIKE '%unavailable%')
          AND (old_lower LIKE '%free%' OR old_lower LIKE '%available%' OR old_lower LIKE '%tier%') THEN 'became_paid'
        WHEN field_changed = 'status_change' THEN 'provider_changed'
        WHEN field_changed IN ('quota_change', 'rate_limit_change')
          AND (
            (new_lower || old_lower) LIKE '%decreas%'
            OR (new_lower || old_lower) LIKE '%reduced%'
            OR (new_lower || old_lower) LIKE '%cut%'
            OR (new_lower || old_lower) LIKE '%lower%'
            OR (new_lower || old_lower) LIKE '%down%'
          ) THEN 'limit_decreased'
        WHEN field_changed IN ('quota_change', 'rate_limit_change')
          AND (
            (new_lower || old_lower) LIKE '%increas%'
            OR (new_lower || old_lower) LIKE '%rais%'
            OR (new_lower || old_lower) LIKE '%higher%'
            OR (new_lower || old_lower) LIKE '%boost%'
            OR (' ' || new_lower || ' ' || old_lower || ' ') LIKE '% up %'
          ) THEN 'limit_increased'
        WHEN field_changed IN ('quota_change', 'rate_limit_change') THEN 'limit_changed'
        WHEN field_changed = 'pricing_change'
          AND (new_lower LIKE '%paid%' OR new_lower LIKE '%price%' OR new_lower LIKE '%cost%')
          AND old_lower LIKE '%free%' THEN 'became_paid'
        WHEN field_changed = 'pricing_change'
          AND new_lower LIKE '%free%'
          AND (old_lower LIKE '%paid%' OR old_lower LIKE '%price%' OR old_lower LIKE '%cost%') THEN 'became_free'
        WHEN field_changed IN ('pricing_change', 'provider_change') THEN 'provider_changed'
        ELSE NULL
      END AS category
    FROM normalized_changes
  )
`;

function changePageWhere(
  filters: ChangePageFilters,
  includeCategory: boolean,
): { sql: string; args: string[] } {
  const clauses = ["1 = 1"];
  const args: string[] = [];
  if (filters.provider) {
    clauses.push("(derived_provider_id IS NULL OR derived_provider_id = ?)");
    args.push(filters.provider);
  }
  if (filters.model) {
    clauses.push("derived_model_id = ?");
    args.push(filters.model);
  }
  if (includeCategory && filters.category) {
    clauses.push("category = ?");
    args.push(filters.category);
  }
  return { sql: clauses.join(" AND "), args };
}

/** Fetch a stable, filtered page of the change archive and global category counts. */
export function getChangePage(
  filters: ChangePageFilters = {},
  options: ChangePageOptions = {},
): ChangePageResult {
  ensureSeeded();
  const db = getDb();
  const limit = Number.isFinite(options.limit)
    ? Math.min(Math.max(Math.trunc(options.limit!), 1), 500)
    : 50;
  const offset = Number.isFinite(options.offset)
    ? Math.min(Math.max(Math.trunc(options.offset!), 0), Number.MAX_SAFE_INTEGER)
    : 0;
  const where = changePageWhere(filters, true);
  const baseWhere = changePageWhere(filters, false);

  const totalRow = db.prepare(
    `${CLASSIFIED_CHANGES_CTE}
     SELECT COUNT(*) AS total
       FROM classified_changes
      WHERE ${where.sql}`,
  ).get(...where.args);
  const rows = db.prepare(
    `${CLASSIFIED_CHANGES_CTE}
     SELECT *
       FROM classified_changes
      WHERE ${where.sql}
      ORDER BY detected_at DESC, id DESC
      LIMIT ? OFFSET ?`,
  ).all(...where.args, limit, offset);
  const countRows = db.prepare(
    `${CLASSIFIED_CHANGES_CTE}
     SELECT category, COUNT(*) AS count
       FROM classified_changes
      WHERE ${baseWhere.sql}
        AND category IS NOT NULL
      GROUP BY category`,
  ).all(...baseWhere.args)
    .map((row) => ({ category: text(row.category), count: numberOrZero(row.count) }));
  const categoryCounts = Object.fromEntries(countRows.map((row) => [row.category, row.count]));

  return {
    changes: rows.map(rowToChange),
    total: numberOrZero(totalRow?.total),
    categoryCounts,
    limit,
    offset,
  };
}

export type SeoEntityType = "model" | "provider" | "harness";

/**
 * Return the newest verification or change timestamp relevant to a sitemap URL.
 * With no entity, this gives the latest site-wide data update for collection pages.
 */
export function getLatestVerifiedOrChangedAt(
  entity?: { type: SeoEntityType; id: string },
): string | null {
  ensureSeeded();
  const db = getDb();
  let verificationWhere = "1 = 1";
  let verificationArgs: string[] = [];
  let changeWhere = "1 = 1";
  let changeArgs: string[] = [];

  if (entity?.type === "model") {
    verificationWhere = "model_id = ?";
    verificationArgs = [entity.id];
    changeWhere = `(
      (ch.entity_type = 'model' AND ch.entity_id = ?)
      OR (
        ch.entity_type = 'availability'
        AND EXISTS (
          SELECT 1 FROM availability a
          WHERE a.model_id = ?
            AND (a.id = ch.entity_id OR a.model_id || '__' || a.provider_id = ch.entity_id)
        )
      )
    )`;
    changeArgs = [entity.id, entity.id];
  } else if (entity?.type === "provider") {
    verificationWhere = "provider_id = ?";
    verificationArgs = [entity.id];
    changeWhere = `(
      (ch.entity_type = 'provider' AND ch.entity_id = ?)
      OR (
        ch.entity_type = 'availability'
        AND EXISTS (
          SELECT 1 FROM availability a
          WHERE a.provider_id = ?
            AND (a.id = ch.entity_id OR a.model_id || '__' || a.provider_id = ch.entity_id)
        )
      )
    )`;
    changeArgs = [entity.id, entity.id];
  } else if (entity?.type === "harness") {
    verificationWhere = "1 = 0";
    changeWhere = "ch.entity_type = 'harness' AND ch.entity_id = ?";
    changeArgs = [entity.id];
  }

  const sql = `
    WITH relevant_changes AS (
      SELECT ch.detected_at, ch.verified_at
      FROM change_history ch
      WHERE ${changeWhere}
    )
    SELECT updated_at
    FROM (
      SELECT verified_at AS updated_at
      FROM verification_history
      WHERE ${verificationWhere}
      UNION ALL
      SELECT detected_at AS updated_at
      FROM relevant_changes
      WHERE detected_at IS NOT NULL
      UNION ALL
      SELECT verified_at AS updated_at
      FROM relevant_changes
      WHERE verified_at IS NOT NULL
    )
    WHERE updated_at IS NOT NULL AND trim(updated_at) <> ''
    ORDER BY datetime(updated_at) DESC
    LIMIT 1
  `;
  const row = db.prepare(sql).get(...changeArgs, ...verificationArgs) as
    | { updated_at?: unknown }
    | undefined;
  return typeof row?.updated_at === "string" && Number.isFinite(Date.parse(row.updated_at))
    ? row.updated_at
    : null;
}

// ---------------------------------------------------------------------------
// Freshness classification — the heart of "data freshness as a first-class system"
// ---------------------------------------------------------------------------

export const STALE_THRESHOLD_DAYS = 30;

export function classifyFreshness(a: Availability, thresholdDays = STALE_THRESHOLD_DAYS): FreshnessTier {
  if (a.status === "unavailable") return "unavailable";
  // Seed/demo rows are explicitly NOT live-verified data, no matter their confidence.
  if (a.dataOrigin === "seed") return "seed_demo";
  if (a.expiresAt && new Date(a.expiresAt).getTime() < Date.now()) return "expired";
  if (a.verificationConfidence === "stale") return "stale";
  if (a.verificationConfidence === "verified") {
    const now = Date.now();
    const verifiedAt = a.lastVerifiedAt ? Date.parse(a.lastVerifiedAt) : Number.NaN;
    if (!Number.isFinite(verifiedAt) || verifiedAt > now) return "stale";
    const ageDays = (now - verifiedAt) / 86400000;
    if (ageDays > thresholdDays) return "stale";
    // A collector may have strong source evidence, but only an admin-verified
    // production row qualifies for the distinct "Live · Verified" freshness tier.
    return a.dataOrigin === "production" ? "live_verified" : "likely";
  }
  if (a.verificationConfidence === "likely") return "likely";
  return "unverified";
}

function routeFreshnessWithClaims(
  availability: Availability,
  claimEvidence: AvailabilityClaimEvidence[],
): FreshnessTier {
  const base = classifyFreshness(availability);
  const byKey = new Map(claimEvidence.map((observation) => [observation.claimKey, observation]));

  if (availability.providerId === "groq") {
    if (
      availability.collectionMode !== "live" ||
      !["live_collector", "production"].includes(availability.dataOrigin ?? "") ||
      !["likely", "live_verified"].includes(base)
    ) {
      return base;
    }
    const exactModelId = availability.modelId;
    const listing = byKey.get("catalog_listing");
    const listingValue = listing?.value as
      | { exactModelId?: unknown; listed?: unknown; active?: unknown }
      | null;
    const freePlan = byKey.get("free_plan_inclusion");
    const freePlanValue = freePlan?.value as
      | { exactModelId?: unknown; included?: unknown }
      | null;
    if (
      listing?.freshness !== "current" ||
      listingValue?.exactModelId !== exactModelId ||
      listingValue.listed !== true ||
      listingValue.active !== true ||
      freePlan?.freshness !== "current" ||
      freePlanValue?.exactModelId !== exactModelId ||
      freePlanValue.included !== true
    ) {
      return "stale";
    }
    return base;
  }

  if (
    availability.providerId === "google" &&
    availability.dataOrigin === "live_collector" &&
    availability.collectionMode === "live" &&
    ["likely", "live_verified"].includes(base)
  ) {
    const exactModelId = availability.modelId;
    const listing = byKey.get("catalog_listing");
    const listingValue = listing?.value as
      | { exactModelId?: unknown; listed?: unknown }
      | null;
    const pricing = byKey.get("pricing");
    const pricingValue = pricing?.value as
      | { exactModelId?: unknown; publishedFreeTier?: unknown }
      | null;
    const lifecycle = byKey.get("lifecycle");
    const lifecycleValue = lifecycle?.value as
      | { exactModelId?: unknown; status?: unknown }
      | null;
    const lifecycleIsServed = [
      "current",
      "current_restricted",
      "scheduled_shutdown",
      "deprecated_alias",
    ].includes(String(lifecycleValue?.status));
    const catalogListed = listingValue?.listed === true;

    if (
      listing?.freshness !== "current" ||
      listingValue?.exactModelId !== exactModelId ||
      pricing?.freshness !== "current" ||
      pricingValue?.exactModelId !== exactModelId ||
      pricingValue.publishedFreeTier !== true ||
      lifecycle?.freshness !== "current" ||
      lifecycleValue?.exactModelId !== exactModelId ||
      (!catalogListed && !lifecycleIsServed)
    ) {
      return "stale";
    }
    return base;
  }

  if (
    availability.providerId === "sambanova" &&
    availability.collectionMode === "live" &&
    ["live_collector", "production"].includes(availability.dataOrigin ?? "") &&
    ["likely", "live_verified"].includes(base)
  ) {
    const exactModelId = availability.modelId;
    const requiredClaims = [
      "catalog_listing",
      "free_plan_inclusion",
      "preview_restriction",
      "capacity_restriction",
      "account_eligibility",
      "pricing",
    ];
    const observations = new Map(claimEvidence.map((observation) => [observation.claimKey, observation]));
    const values = new Map(
      requiredClaims.map((claimKey) => {
        const value = observations.get(claimKey)?.value;
        return [
          claimKey,
          value && typeof value === "object" ? (value as Record<string, unknown>) : {},
        ];
      }),
    );
    const limits = values.get("free_plan_inclusion")?.rateLimits;
    const rateLimits =
      limits && typeof limits === "object" ? (limits as Record<string, unknown>) : null;

    if (
      !requiredClaims.every((claimKey) => observations.get(claimKey)?.freshness === "current") ||
      requiredClaims.some((claimKey) => values.get(claimKey)?.exactModelId !== exactModelId) ||
      values.get("catalog_listing")?.listed !== true ||
      values.get("free_plan_inclusion")?.included !== true ||
      typeof rateLimits?.rpm !== "number" ||
      typeof rateLimits?.rpd !== "number" ||
      typeof rateLimits?.tpd !== "number" ||
      rateLimits.tpdUnit !== "tokens/day" ||
      !["confirmed", "unknown"].includes(String(values.get("preview_restriction")?.status)) ||
      !["confirmed", "unknown"].includes(String(values.get("capacity_restriction")?.status)) ||
      values.get("account_eligibility")?.status !== "unknown" ||
      values.get("account_eligibility")?.evaluation !== "checked" ||
      values.get("pricing")?.classification !== "unknown" ||
      values.get("pricing")?.evaluation !== "checked"
    ) {
      return "stale";
    }
    return base;
  }

  if (
    availability.dataOrigin !== "live_collector" ||
    availability.collectionMode !== "live" ||
    !["likely", "live_verified"].includes(base)
  ) {
    return base;
  }

  if (availability.providerId !== "openrouter") return base;
  const exactModelId = availability.modelId.startsWith("openrouter__")
    ? availability.modelId.slice("openrouter__".length)
    : null;
  const listing = byKey.get("catalog_listing");
  const listingValue = listing?.value as { exactModelId?: unknown; listed?: unknown } | null;
  const pricing = byKey.get("pricing");
  const pricingValue = pricing?.value as
    | { exactModelId?: unknown; classification?: unknown }
    | null;

  if (
    !exactModelId ||
    listing?.freshness !== "current" ||
    listingValue?.exactModelId !== exactModelId ||
    listingValue.listed !== true ||
    pricing?.freshness !== "current" ||
    pricingValue?.exactModelId !== exactModelId ||
    pricingValue.classification !== "zero_cost_inference"
  ) {
    return "stale";
  }
  return base;
}

export function isFreeAccess(a: Availability): boolean {
  return a.isActive && FREE_STATUSES.includes(a.status);
}

/**
 * Canonical free-access classification, shared by the cross-provider table,
 * pricing helpers, and the verification queue so the "is this route free?"
 * decision has a single source of truth.
 */
export function isRouteFree(
  accessType: AccessType,
  inputPricePerMillion: number | null,
  outputPricePerMillion: number | null,
): boolean {
  return (
    accessType === "free_local" ||
    accessType === "completely_free" ||
    (inputPricePerMillion === 0 && outputPricePerMillion === 0) ||
    [
      "free_tier",
      "free_credits",
      "free_with_limits",
      "free_through_aggregator",
      "free_through_harness",
      "temporarily_free",
    ].includes(accessType)
  );
}

/**
 * Renders the "Free pricing" cell for a route. Reuses the canonical isRouteFree
 * classification so genuinely free routes (free_local, completely_free, zero
 * price, or other free access types) can never render as "Paid" or "$null/M".
 * Free routes still surface a real per-token price when one is known.
 */
export function freeRoutePriceLabel(
  accessType: AccessType,
  inputPricePerMillion: number | null,
  outputPricePerMillion: number | null,
): string {
  if (isRouteFree(accessType, inputPricePerMillion, outputPricePerMillion)) {
    const reportedPrices = reportedTokenPriceLabel(inputPricePerMillion, outputPricePerMillion);
    return reportedPrices ? `Reported: ${reportedPrices}` : "Free $0";
  }
  return "Paid";
}

/** Formats source-reported token prices without implying they apply after a free quota. */
export function reportedTokenPriceLabel(
  inputPricePerMillion: number | null,
  outputPricePerMillion: number | null,
): string | null {
  const prices = [
    inputPricePerMillion == null ? null : { label: "in", value: inputPricePerMillion },
    outputPricePerMillion == null ? null : { label: "out", value: outputPricePerMillion },
  ].filter((price): price is { label: string; value: number } => price !== null);

  if (prices.length === 0 || prices.every(({ value }) => value === 0)) return null;
  return prices.map(({ label, value }) => `$${value}/M ${label}`).join(" · ");
}

// ---------------------------------------------------------------------------
// Enriched model view (model + its free routes) — loads the whole graph once
// to avoid N+1 queries as the dataset grows.
// ---------------------------------------------------------------------------

export interface ModelFreeRoute {
  availability: Availability;
  provider: Provider;
  freshness: FreshnessTier;
  sources: Source[];
  claimEvidence: AvailabilityClaimEvidence[];
}

export interface WithheldModelRoute {
  availability: Availability;
  provider: Provider;
  sources: Source[];
  claimEvidence: AvailabilityClaimEvidence[];
}

export interface ModelView extends Model {
  routes: ModelFreeRoute[];
  freeRouteCount: number;
  bestAccessType: AccessType | null;
  bestStatus: AvailabilityStatus | null;
  bestConfidence: VerificationConfidence;
  bestFreshness: FreshnessTier;
  bestCollectionMode: CollectionMode;
  noPaymentMethod: boolean;
  noCreditCard: boolean;
  lowFriction: boolean;
  harnessCount: number;
  // transparent: is the ranking for this model built on stale/seed data?
  dataQuality: "live" | "mixed" | "seed" | "stale";
}

export interface Graph {
  models: Model[];
  modelMap: Map<string, Model>;
  providerMap: Map<string, Provider>;
  availByModel: Map<string, Availability[]>;
  hcByModel: Map<string, HarnessCompat[]>;
  sourcesByAvail: Map<string, Source[]>;
  claimEvidenceByAvail: Map<string, AvailabilityClaimEvidence[]>;
}

export function loadGraph(includeHistorical = false): Graph {
  const db = getDb();
  const models = db.prepare("SELECT * FROM models").all().map(rowToModel);
  const providers = db.prepare("SELECT * FROM providers").all().map(rowToProvider);
  const allAvail = db.prepare("SELECT * FROM availability").all().map(rowToAvailability);
  const avail = includeHistorical ? allAvail : allAvail.filter((a) => a.isActive);
  const hc = db.prepare("SELECT * FROM model_harness_compatibility").all().map(rowToHc);
  const links = db.prepare(`
    SELECT aus.availability_id AS linked_availability_id, s.* FROM availability_sources aus
    JOIN sources s ON s.id = aus.source_id
  `).all();
  const claimEvidenceRows = db.prepare(
    "SELECT * FROM availability_claim_evidence",
  ).all();

  const modelMap = new Map(models.map((m) => [m.id, m]));
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const availByModel = new Map<string, Availability[]>();
  for (const a of avail) {
    if (!availByModel.has(a.modelId)) availByModel.set(a.modelId, []);
    availByModel.get(a.modelId)!.push(a);
  }
  const hcByModel = new Map<string, HarnessCompat[]>();
  for (const c of hc) {
    if (!hcByModel.has(c.modelId)) hcByModel.set(c.modelId, []);
    hcByModel.get(c.modelId)!.push(c);
  }
  const sourcesByAvail = new Map<string, Source[]>();
  for (const r of links) {
    const s = rowToSource(r);
    const availabilityId = text(r.linked_availability_id);
    if (!sourcesByAvail.has(availabilityId)) sourcesByAvail.set(availabilityId, []);
    sourcesByAvail.get(availabilityId)!.push(s);
  }
  const claimEvidenceByAvail = new Map<string, AvailabilityClaimEvidence[]>();
  for (const row of claimEvidenceRows) {
    const evidence = rowToClaimEvidence(row as SqlRow);
    if (!evidence) continue;
    if (!claimEvidenceByAvail.has(evidence.availabilityId)) {
      claimEvidenceByAvail.set(evidence.availabilityId, []);
    }
    claimEvidenceByAvail.get(evidence.availabilityId)!.push(evidence);
  }
  return {
    models,
    modelMap,
    providerMap,
    availByModel,
    hcByModel,
    sourcesByAvail,
    claimEvidenceByAvail,
  };
}

function enrichModel(m: Model, g: Graph): ModelView {
  const availList = (g.availByModel.get(m.id) ?? []).filter(
    (a) => isFreeAccess(a) && !isArchivedGoogleGeminiAliasRoute(a),
  );
  const routes = availList
    .map((a) => modelFreeRoute(a, g))
    .filter((route): route is ModelFreeRoute => route !== null);

  const hc = g.hcByModel.get(m.id) ?? [];
  const confRank: Record<VerificationConfidence, number> = { verified: 3, likely: 2, unverified: 1, stale: 0 };
  const freshRank: Record<FreshnessTier, number> = {
    live_verified: 3, likely: 2, seed_demo: 1, unverified: 1, stale: 0, expired: 0, unavailable: 0,
  };
  const statusRank: Record<string, number> = { available: 3, limited: 2, degraded: 1, temporarily_free: 2, unavailable: 0, unknown: 1 };

  let best: ModelFreeRoute | null = null;
  for (const r of routes) {
    if (!best) { best = r; continue; }
    const score = (x: ModelFreeRoute) =>
      (confRank[x.availability.verificationConfidence] * 10) +
      (freshRank[x.freshness] * 10) +
      (statusRank[x.availability.status] || 0) * 3 +
      (x.availability.requiresPaymentMethod ? 0 : 5) +
      (x.availability.requiresApiKey ? 0 : 2);
    if (score(r) > score(best)) best = r;
  }

  // Evidence-based: "no card" is only true when the requirement is *known* to be
  // absent. An unknown payment requirement is NEVER treated as "no card". (req 9)
  const noPaymentMethod = routes.length > 0 && routes.every((r) => r.availability.paymentRequirementKnown && !r.availability.requiresPaymentMethod);
  const noCreditCard = noPaymentMethod;
  const lowFriction = routes.length > 0 && routes.some((r) => !r.availability.requiresPaymentMethod && !r.availability.requiresSignup);

  const tiers = routes.map((r) => r.freshness);
  let dataQuality: ModelView["dataQuality"] = "live";
  if (tiers.length === 0) dataQuality = "seed";
  else if (tiers.every((t) => t === "seed_demo")) dataQuality = "seed";
  else if (tiers.some((t) => t === "seed_demo" || t === "stale" || t === "expired" || t === "unverified")) dataQuality = "mixed";
  else if (tiers.some((t) => t === "stale" || t === "expired")) dataQuality = "stale";
  else dataQuality = "live";

  return {
    ...m,
    routes,
    freeRouteCount: routes.length,
    bestAccessType: best?.availability.accessType ?? null,
    bestStatus: best?.availability.status ?? null,
    bestConfidence: best?.availability.verificationConfidence ?? "unverified",
    bestFreshness: best?.freshness ?? "seed_demo",
    bestCollectionMode: best?.availability.collectionMode ?? "seed",
    noPaymentMethod,
    noCreditCard,
    lowFriction,
    harnessCount: hc.length,
    dataQuality,
  };
}

function modelFreeRoute(availability: Availability, graph: Graph): ModelFreeRoute | null {
  const provider = graph.providerMap.get(availability.providerId);
  if (!provider) return null;
  const claimEvidence = graph.claimEvidenceByAvail.get(availability.id) ?? [];
  return {
    availability,
    provider,
    freshness: routeFreshnessWithClaims(availability, claimEvidence),
    sources: graph.sourcesByAvail.get(availability.id) ?? [],
    claimEvidence,
  };
}

export function getModelViews(): ModelView[] {
  ensureSeeded();
  const g = loadGraph();
  return g.models
    .map((model) => enrichModel(model, g))
    .filter((view) => {
      if (!getGeminiAliasArchiveForModel(view.id, view.providerId)) return true;
      return (g.availByModel.get(view.id) ?? []).some(
        (availability) => !isArchivedGoogleGeminiAliasRoute(availability),
      );
    });
}

/** Models that currently have at least one free access route. */
export function getFreeModels(): ModelView[] {
  return getModelViews().filter((m) => m.freeRouteCount > 0);
}

export function getModelView(id: string): (
  ModelView & {
    harnessCompat: HarnessCompat[];
    sources: Source[];
    changes: ChangeHistory[];
    withheldRoutes: WithheldModelRoute[];
    archivedRoutes: ModelFreeRoute[];
  }
) | null {
  const m = getModel(id);
  if (!m) return null;
  const g = loadGraph();
  const mv = enrichModel(m, g);
  const historyGraph = loadGraph(true);
  const archivedRoutes = (historyGraph.availByModel.get(id) ?? [])
    .filter(isArchivedGoogleGeminiAliasRoute)
    .map((availability) => modelFreeRoute(availability, historyGraph))
    .filter((route): route is ModelFreeRoute => route !== null);
  const withheldRoutes = (historyGraph.availByModel.get(id) ?? []).flatMap((availability) => {
    if (
      isArchivedGoogleGeminiAliasRoute(availability) ||
      (availability.providerId !== "groq" && availability.providerId !== "google") ||
      availability.isActive ||
      availability.status !== "unknown"
    ) {
      return [];
    }
    const claimEvidence = historyGraph.claimEvidenceByAvail.get(availability.id) ?? [];
    const requiredClaims = availability.providerId === "google"
      ? ["catalog_listing", "pricing", "lifecycle"]
      : ["catalog_listing", "free_plan_inclusion"];
    if (!requiredClaims.every((claimKey) => claimEvidence.some((observation) => observation.claimKey === claimKey))) {
      return [];
    }
    const provider = historyGraph.providerMap.get(availability.providerId);
    if (!provider) return [];
    return [{
      availability,
      provider,
      sources: historyGraph.sourcesByAvail.get(availability.id) ?? [],
      claimEvidence,
    }];
  }) satisfies WithheldModelRoute[];
  return {
    ...mv,
    withheldRoutes,
    archivedRoutes,
    harnessCompat: g.hcByModel.get(id) ?? [],
    sources: getSources({ modelId: id }),
    changes: getChanges(200).filter((c) => c.entityId.includes(id) || c.entityId.includes(`${m.providerId}__`)),
  };
}

/**
 * Strip a known `provider__` prefix to get a model's canonical key. This lets us
 * compare the same logical model across providers, e.g. `gemini-2.5-flash`
 * (Google direct) vs `openrouter__gemini-2.5-flash` (aggregator).
 */
export function canonicalModelKey(id: string): string {
  const i = id.indexOf("__");
  const afterPrefix = i > -1 ? id.slice(i + 2) : id;
  const slash = afterPrefix.indexOf("/");
  return slash > -1 ? afterPrefix.slice(slash + 1) : afterPrefix;
}

export interface CrossProviderRoute {
  availabilityId: string;
  modelId: string;
  modelName: string;
  providerId: string;
  providerName: string;
  providerCategory: string;
  accessType: AccessType;
  status: string;
  isFree: boolean;
  inputPricePerMillion: number | null;
  outputPricePerMillion: number | null;
  rateLimitRpm: number | null;
  rateLimitTpm: number | null;
  dailyLimit: number | null;
  requiresApiKey: boolean;
  requiresPaymentMethod: boolean;
  requiresSignup: boolean;
  verificationConfidence: string;
  lastVerifiedAt: string | null;
}

/** Free + paid routes for the same logical model across all providers. */
export function getCrossProviderRoutes(modelId: string): CrossProviderRoute[] {
  const key = canonicalModelKey(modelId);
  const rows = getDb()
    .prepare(
      `SELECT a.id AS availability_id, m.id AS model_id, m.name AS model_name,
              m.provider_id AS provider_id, p.name AS provider_name, p.category AS provider_category,
              a.access_type AS access_type, a.status AS status,
              a.input_price_per_million AS input_price_per_million, a.output_price_per_million AS output_price_per_million,
              a.rate_limit_rpm AS rate_limit_rpm, a.rate_limit_tpm AS rate_limit_tpm, a.daily_limit AS daily_limit,
              a.requires_api_key AS requires_api_key, a.requires_payment_method AS requires_payment_method, a.requires_signup AS requires_signup,
              a.verification_confidence AS verification_confidence, a.last_verified_at AS last_verified_at
         FROM availability a
         JOIN models m ON m.id = a.model_id
         JOIN providers p ON p.id = a.provider_id
         WHERE (CASE WHEN instr(substr(m.id, instr(m.id,'__')+2),'/')>0 THEN substr(m.id, instr(m.id,'__')+2+instr(substr(m.id, instr(m.id,'__')+2),'/')) ELSE CASE WHEN instr(m.id,'__')>0 THEN substr(m.id, instr(m.id,'__')+2) ELSE m.id END END) = ?
          AND a.is_active = 1
         ORDER BY (CASE WHEN a.access_type = 'free_local'
             OR a.access_type = 'completely_free'
             OR (a.input_price_per_million = 0 AND a.output_price_per_million = 0)
             OR a.access_type IN ('free_tier','free_credits','free_with_limits','free_through_aggregator','free_through_harness','temporarily_free')
            THEN 0 ELSE 1 END), p.name`
    )
    .all(key);
  return rows.map((r) => {
    const accessType = text(r.access_type) as AccessType;
    const inputPricePerMillion = nullableNumber(r.input_price_per_million);
    const outputPricePerMillion = nullableNumber(r.output_price_per_million);
    return {
    availabilityId: text(r.availability_id),
    modelId: text(r.model_id),
    modelName: text(r.model_name),
    providerId: text(r.provider_id),
    providerName: text(r.provider_name),
    providerCategory: text(r.provider_category),
    accessType,
    status: text(r.status),
    isFree: isRouteFree(accessType, inputPricePerMillion, outputPricePerMillion),
    inputPricePerMillion,
    outputPricePerMillion,
    rateLimitRpm: nullableNumber(r.rate_limit_rpm),
    rateLimitTpm: nullableNumber(r.rate_limit_tpm),
    dailyLimit: nullableNumber(r.daily_limit),
    requiresApiKey: !!r.requires_api_key,
    requiresPaymentMethod: !!r.requires_payment_method,
    requiresSignup: !!r.requires_signup,
    verificationConfidence: text(r.verification_confidence),
    lastVerifiedAt: nullableText(r.last_verified_at),
  };
  }).filter((route) => !isArchivedGoogleGeminiAliasRoute({
    id: route.availabilityId,
    modelId: route.modelId,
    providerId: route.providerId,
  }));
}

// ---------------------------------------------------------------------------
// Filtering / search
// ---------------------------------------------------------------------------

export interface ModelFilters {
  q?: string;
  access?: AccessType[];
  coding?: boolean;
  reasoning?: boolean;
  vision?: boolean;
  toolCalling?: boolean;
  structuredOutput?: boolean;
  longContext?: boolean;
  openSource?: boolean;
  provider?: string[];
  harness?: string;
  noPayment?: boolean;
  noSignup?: boolean;
  apiKeyRequired?: boolean | null;
  minContext?: number;
  verified?: VerificationConfidence[];
  origin?: DataOrigin[];
  collection_mode?: CollectionMode[];
  expiring?: number;
  sort?: "live-first" | "relevance" | "context" | "coding" | "recent" | "freshness" | "reliability";
}

function earliestExpiringFreeRoute(view: ModelView, days: number, now: number): number {
  let earliest = Number.POSITIVE_INFINITY;
  for (const { availability } of view.routes) {
    if (
      !isFreeAccess(availability) ||
      !isRouteFree(
        availability.accessType,
        availability.inputPricePerMillion,
        availability.outputPricePerMillion,
      ) ||
      !isExpiringWithinDays(availability.expiresAt, days, now)
    ) {
      continue;
    }
    earliest = Math.min(earliest, expirationSortValue(availability.expiresAt));
  }
  return earliest;
}

export function queryModels(f: ModelFilters): ModelView[] {
  let views = getModelViews().filter((m) => m.freeRouteCount > 0 || f.q);
  const expiringNow = f.expiring === undefined ? undefined : Date.now();

  if (f.q) {
    const q = f.q.toLowerCase();
    views = views.filter((m) => {
      const provNames = m.routes.map((r) => r.provider.name.toLowerCase());
      return (
        m.name.toLowerCase().includes(q) ||
        (m.family ?? "").toLowerCase().includes(q) ||
        provNames.some((n) => n.includes(q)) ||
        (m.providerId ?? "").toLowerCase().includes(q) ||
        (m.description ?? "").toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q)
      );
    });
  }
  if (f.access && f.access.length) {
    views = views.filter((m) => m.routes.some((r) => f.access!.includes(r.availability.accessType)));
  }
  if (f.verified && f.verified.length) {
    views = views.filter((m) => f.verified!.includes(m.bestConfidence));
  }
  if (f.origin && f.origin.length) {
    const origins = f.origin;
    views = views.filter((m) => m.routes.some((r) => origins.includes(r.availability.dataOrigin as DataOrigin)));
  }
  if (f.collection_mode && f.collection_mode.length) {
    const modes = f.collection_mode;
    views = views.filter((m) => m.routes.some((r) => modes.includes(r.availability.collectionMode ?? "live")));
  }
  if (f.coding) views = views.filter((m) => (m.codingCapability ?? 0) >= 4);
  if (f.reasoning) views = views.filter((m) => m.reasoningSupport);
  if (f.vision) views = views.filter((m) => m.visionSupport);
  if (f.toolCalling) views = views.filter((m) => m.toolCalling);
  if (f.structuredOutput) views = views.filter((m) => m.structuredOutput);
  if (f.longContext) views = views.filter((m) => (m.contextWindow ?? 0) >= 100000);
  if (f.openSource) views = views.filter((m) => m.isOpenSource);
  if (f.provider && f.provider.length) {
    views = views.filter((m) => m.routes.some((r) => f.provider!.includes(r.provider.id)));
  }
  if (f.harness) {
    const hcIds = new Set(getHarnessCompat({ harnessId: f.harness }).map((h) => h.modelId));
    views = views.filter((m) => hcIds.has(m.id));
  }
  if (f.noPayment) views = views.filter((m) => m.noPaymentMethod);
  if (f.noSignup) views = views.filter((m) => m.routes.some((r) => !r.availability.requiresSignup));
  if (f.apiKeyRequired === true) views = views.filter((m) => m.routes.some((r) => r.availability.requiresApiKey));
  if (f.apiKeyRequired === false) views = views.filter((m) => m.routes.some((r) => !r.availability.requiresApiKey));
  if (f.minContext) views = views.filter((m) => (m.contextWindow ?? 0) >= f.minContext!);
  if (f.expiring !== undefined && expiringNow !== undefined) {
    views = views.filter((view) =>
      Number.isFinite(earliestExpiringFreeRoute(view, f.expiring!, expiringNow)),
    );
  }

  switch (f.sort) {
    case "context":
      views.sort((a, b) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0));
      break;
    case "coding":
      views.sort((a, b) => (b.codingCapability ?? 0) - (a.codingCapability ?? 0));
      break;
    case "recent":
      views.sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? ""));
      break;
    case "freshness":
      views.sort((a, b) => freshnessSortKey(b.bestFreshness) - freshnessSortKey(a.bestFreshness));
      break;
    case "reliability":
      views.sort((a, b) => confSortKey(b.bestConfidence) - confSortKey(a.bestConfidence));
      break;
    case "live-first":
      views.sort((a, b) => {
        const modeRank: Record<CollectionMode, number> = { live: 3, frozen: 2, seed: 1 };
        const aRank = modeRank[a.bestCollectionMode ?? "seed"];
        const bRank = modeRank[b.bestCollectionMode ?? "seed"];
        if (aRank !== bRank) return bRank - aRank;
        // Within each group, preserve relevance ranking: capability first, then context
        return (b.codingCapability ?? 0) - (a.codingCapability ?? 0) || (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
      });
      break;
    default:
      // Relevance: capability first, NOT number of routes — avoid rewarding a
      // model merely for being listed through many providers.
      views.sort((a, b) => (b.codingCapability ?? 0) - (a.codingCapability ?? 0) || (b.contextWindow ?? 0) - (a.contextWindow ?? 0));
  }
  if (f.expiring !== undefined && expiringNow !== undefined) {
    views.sort((a, b) =>
      earliestExpiringFreeRoute(a, f.expiring!, expiringNow) -
        earliestExpiringFreeRoute(b, f.expiring!, expiringNow) ||
      a.id.localeCompare(b.id),
    );
  }
  return views;
}

function freshnessSortKey(t: FreshnessTier): number {
  return { live_verified: 6, likely: 4, unverified: 2, seed_demo: 1, stale: 0, expired: 0, unavailable: -1 }[t];
}

export function isLiveFreshness(t: FreshnessTier): boolean {
  return t === "live_verified" || t === "likely";
}

export function confSortKey(c: VerificationConfidence): number {
  return { verified: 4, likely: 3, unverified: 1, stale: 0 }[c];
}

// ---------------------------------------------------------------------------
// Scoring for "best free" rankings — transparent, route-count independent
// ---------------------------------------------------------------------------

export interface ScoreBreakdown {
  total: number;
  capability: number;
  freeAccess: number;
  reliability: number;
  freshness: number;
  availability: number;
}

export interface ScoredModel {
  view: ModelView;
  score: ScoreBreakdown;
}

const ACCESS_QUALITY: Record<AccessType, number> = {
  completely_free: 25,
  free_local: 25,
  free_tier: 20,
  free_with_limits: 14,
  free_credits: 15,
  free_through_aggregator: 15,
  free_through_harness: 12,
  temporarily_free: 8,
  community_unofficial: 6,
  direct_api: 20,
};

export function scoreModel(m: ModelView): ScoreBreakdown {
  const cap = (m.codingCapability ?? 0) * (m.reasoningSupport ? 1.2 : 1) + (m.visionSupport ? 2 : 0) + (m.toolCalling ? 1 : 0);
  const capability = Math.min(30, cap * 2.2);

  // best free-access quality across routes (does NOT sum route count)
  let bestAccess = 0;
  let maxQuota = 0;
  for (const r of m.routes) {
    bestAccess = Math.max(bestAccess, ACCESS_QUALITY[r.availability.accessType] ?? 0);
    if (r.availability.dailyLimit) maxQuota = Math.max(maxQuota, r.availability.dailyLimit);
    else if (r.availability.monthlyLimit) maxQuota = Math.max(maxQuota, r.availability.monthlyLimit / 30);
    else if (r.availability.freeQuotaValue && r.availability.freeQuotaUnit === "requests") {
      const mult = r.availability.freeQuotaPeriod === "day" ? 1 : r.availability.freeQuotaPeriod === "minute" ? 1440 : 1;
      maxQuota = Math.max(maxQuota, (r.availability.freeQuotaValue ?? 0) * mult);
    } else if (r.availability.freeQuotaValue && r.availability.freeQuotaUnit === "dollars") {
      maxQuota = Math.max(maxQuota, 500);
    } else if (r.availability.accessType === "free_local") {
      maxQuota = Math.max(maxQuota, 100000);
    }
  }
  const quotaBonus = Math.min(12, Math.log10(Math.max(10, maxQuota)) * 3);
  const freeAccess = Math.round(Math.min(25, bestAccess + quotaBonus * 0.4));

  // Reliability is derived from the *trust tier* (data origin + confidence), not
  // the raw `verification_confidence` column alone. A seed/demo row can be stored
  // with confidence "verified", but it is still demo data and must not outrank a
  // live_collector "likely" row — otherwise curated seed dominates real live data.
  const relRank: Record<FreshnessTier, number> = {
    live_verified: 18,
    likely: 11,
    unverified: 3,
    seed_demo: 5,
    stale: 0,
    expired: 0,
    unavailable: 0,
  };
  const reliability = relRank[m.bestFreshness] ?? 0;

  const freshRank: Record<FreshnessTier, number> = {
    live_verified: 15, likely: 10, unverified: 3, seed_demo: 4, stale: 0, expired: 0, unavailable: 0,
  };
  const freshness = freshRank[m.bestFreshness] ?? 0;

  const statusRank: Record<string, number> = { available: 15, limited: 10, degraded: 5, temporarily_free: 10, unknown: 4, unavailable: 0 };
  const availability = statusRank[m.bestStatus ?? "unknown"] ?? 4;

  const total = Math.round(capability + freeAccess + reliability + freshness + availability);
  return {
    total,
    capability: Math.round(capability),
    freeAccess,
    reliability,
    freshness,
    availability,
  };
}

export function rankModels(views: ModelView[], predicate?: (m: ModelView) => boolean): ScoredModel[] {
  return views
    .filter((m) => (predicate ? predicate(m) : true))
    .map((view) => ({ view, score: scoreModel(view) }))
    .sort((a, b) => b.score.total - a.score.total);
}

// ---------------------------------------------------------------------------
// Contradiction / data-quality detection
// ---------------------------------------------------------------------------

export interface DataIssue {
  severity: "critical" | "warning" | "info";
  entityType: string;
  entityId: string;
  code: string;
  message: string;
}

export function detectDataQualityIssues(): DataIssue[] {
  ensureSeeded();
  const issues: DataIssue[] = [];
  const providers = getAllProviders();
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const avail = getAvailability({ activeOnly: true });

  for (const a of avail) {
    const push = (severity: DataIssue["severity"], code: string, message: string) =>
      issues.push({ severity, entityType: "availability", entityId: a.id, code, message });

    if (a.accessType === "completely_free" && a.requiresPaymentMethod) {
      push("critical", "free_requires_payment", "Route is marked completely_free but requires a payment method.");
    }
    if (a.accessType === "free_local" && a.requiresApiKey) {
      push("warning", "local_requires_key", "Local/self-hosted route requires an API key (should be keyless).");
    }
    if (a.accessType === "free_local" && a.requiresSignup) {
      push("warning", "local_requires_signup", "Local/self-hosted route requires signup (should be standalone).");
    }
    if ((a.inputPricePerMillion != null && a.inputPricePerMillion > 0) || (a.outputPricePerMillion != null && a.outputPricePerMillion > 0)) {
      push("warning", "free_has_price", "Free route carries a non-zero price per million tokens.");
    }
    if (a.lastVerifiedAt && new Date(a.lastVerifiedAt).getTime() > Date.now() + 86400000) {
      push("critical", "future_verification", "Verification date is in the future.");
    }
    if (a.expiresAt && new Date(a.expiresAt).getTime() < Date.now() && a.status !== "unavailable") {
      push("warning", "expired_still_available", "Promotional/expiry date has passed but route is still marked available.");
    }
    const prov = providerMap.get(a.providerId);
    if (prov && prov.status === "unavailable" && FREE_STATUSES.includes(a.status)) {
      push("warning", "provider_unavailable", `Route is '${a.status}' via a provider marked '${prov.status}'.`);
    }
    if (prov && prov.requiresPaymentMethod && !a.requiresPaymentMethod && a.accessType === "completely_free") {
      push("warning", "provider_requires_card", "Route claims no card but its provider requires a payment method.");
    }
    const linked = getAvailabilitySources(a.id);
    if (linked.length === 0 && !a.sourceUrl) {
      push("warning", "missing_source", "Availability claim has no linked source.");
    }
    const hasQuota = a.freeQuotaValue != null || a.dailyLimit != null || a.monthlyLimit != null;
    if (!hasQuota && a.accessType !== "free_local" && a.accessType !== "free_through_harness" && a.accessType !== "direct_api") {
      push("info", "missing_quota", "Free route has no recorded quota (value/period/daily/monthly).");
    }
  }

  // Cross-claim contradictions: the same provider/model should not simultaneously
  // assert two materially different things (e.g. "completely_free" and
  // "free_with_limits", or "available" and "unavailable") on verified/likely rows.
  const byKey = new Map<string, Availability[]>();
  for (const a of avail) {
    if (a.verificationConfidence === "unverified") continue;
    const k = `${a.modelId}__${a.providerId}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(a);
  }
  for (const [key, rows] of byKey) {
    const accessTypes = new Set(rows.map((r) => r.accessType));
    if (rows.length >= 2 && accessTypes.size >= 2) {
      issues.push({
        severity: "critical",
        entityType: "availability",
        entityId: key,
        code: "same_provider_conflicting_access",
        message: `Provider claims ${accessTypes.size} conflicting free-access types (${[...accessTypes].join(", ")}) for the same model.`,
      });
    }
    const statuses = new Set(rows.map((r) => r.status));
    if (statuses.has("available") && statuses.has("unavailable")) {
      issues.push({
        severity: "warning",
        entityType: "availability",
        entityId: key,
        code: "same_provider_conflicting_status",
        message: "Provider reports the same model as both available and unavailable.",
      });
    }
  }

  const brokenSources = getDb().prepare(
    `SELECT id, title, consecutive_failures
       FROM sources
      WHERE last_check_status = 'broken'
        AND consecutive_failures >= 2
      ORDER BY id`
  ).all() as { id: string; title: string | null; consecutive_failures: number }[];
  for (const source of brokenSources) {
    const title = source.title ? ` "${source.title}"` : "";
    issues.push({
      severity: "warning",
      entityType: "source",
      entityId: source.id,
      code: "broken_source",
      message: `Source${title} failed ${source.consecutive_failures} consecutive liveness checks (HTTP 404/410 or DNS).`,
    });
  }

  return issues;
}

/** Return only actionable findings; informational completeness gaps are not contradictions. */
export function detectContradictions(): DataIssue[] {
  return detectDataQualityIssues().filter((issue) => issue.severity !== "info");
}

// ---------------------------------------------------------------------------
// Verification queue — first-class admin workflow
// ---------------------------------------------------------------------------

export type QueueSeverity = "all" | "critical" | "warning" | "info";

export interface VerificationQueueItem {
  availabilityId: string;
  modelId: string;
  providerId: string;
  modelName: string;
  providerName: string;
  accessType: AccessType;
  status: AvailabilityStatus;
  confidence: VerificationConfidence;
  freshness: FreshnessTier;
  dataOrigin: DataOrigin;
  lastVerifiedAt: string | null;
  ageDays: number;
  reason: string;
  urgency: number;
}

export function needsVerification(a: Availability): boolean {
  const fresh = classifyFreshness(a);
  return (
    a.dataOrigin === "seed" ||
    fresh === "stale" ||
    fresh === "expired" ||
    fresh === "unverified" ||
    a.status === "unavailable"
  );
}

export function getVerificationQueue(filters: { provider?: string; model?: string; severity?: QueueSeverity } = {}): VerificationQueueItem[] {
  ensureSeeded();
  const g = loadGraph();
  const out: VerificationQueueItem[] = [];
  const allActive = getAvailability({ activeOnly: true });
  const sevByEntity = new Map<string, DataIssue["severity"]>();
  for (const issue of detectContradictions()) {
    const cur = sevByEntity.get(issue.entityId);
    if (issue.severity === "critical" || (issue.severity === "warning" && cur !== "critical") || (!cur)) {
      sevByEntity.set(issue.entityId, issue.severity);
    }
  }
  for (const a of allActive) {
    if (!needsVerification(a)) continue;
    if (filters.provider && a.providerId !== filters.provider) continue;
    if (filters.model && a.modelId !== filters.model) continue;
    const m = g.modelMap.get(a.modelId);
    const p = g.providerMap.get(a.providerId);
    const fresh = classifyFreshness(a);
    const ageDays = a.lastVerifiedAt ? Math.floor((Date.now() - new Date(a.lastVerifiedAt).getTime()) / 86400000) : 9999;
    let reason = "Seed/demo data not yet verified against a live source.";
    if (fresh === "stale") reason = `Last verified ${ageDays}d ago (>${STALE_THRESHOLD_DAYS}d threshold).`;
    else if (fresh === "expired") reason = "Promotional/expiry date has passed.";
    else if (fresh === "unverified") reason = "No positive verification recorded.";
    else if (a.status === "unavailable") reason = "Route currently marked unavailable.";
    const issueSev = sevByEntity.get(a.id);
    if (filters.severity && filters.severity !== "all" && issueSev !== filters.severity) continue;
    const urgency =
      (issueSev === "critical" ? 100000 : issueSev === "warning" ? 10000 : 0) +
      (a.dataOrigin === "seed" ? 5000 : 0) +
      ageDays;
    out.push({
      availabilityId: a.id,
      modelId: a.modelId,
      providerId: a.providerId,
      modelName: m?.name ?? a.modelId,
      providerName: p?.name ?? a.providerId,
      accessType: a.accessType,
      status: a.status,
      confidence: a.verificationConfidence,
      freshness: fresh,
      dataOrigin: a.dataOrigin ?? "seed",
      lastVerifiedAt: a.lastVerifiedAt,
      ageDays,
      reason,
      urgency,
    });
  }
  out.sort((x, y) => y.urgency - x.urgency);
  return out;
}

// ---------------------------------------------------------------------------
// Dashboard stats
// ---------------------------------------------------------------------------

export interface DashboardStats {
  totalFreeModels: number;
  totalProviders: number;
  totalHarnesses: number;
  freeApiProviders: number;
  harnessFreeModels: number;
  newlyFree: ChangeHistory[];
  recentlyRemoved: ChangeHistory[];
  alerts: { level: "info" | "warn" | "new" | "down" | "seed"; text: string; href?: string }[];
  needsVerificationCount: number;
  contradictionCount: number;
  seedCount: number;
  staleCount: number;
}

export function getStaleCount(thresholdDays = STALE_THRESHOLD_DAYS): number {
  ensureSeeded();
  const cutoff = new Date(Date.now() - thresholdDays * 86400000).toISOString().slice(0, 10);
  return getAvailability({ activeOnly: true }).filter(
    (availability) =>
      availability.dataOrigin !== "seed" &&
      (!availability.lastVerifiedAt || availability.lastVerifiedAt < cutoff),
  ).length;
}

// ---------------------------------------------------------------------------
// Data state — distinguishes LIVE COLLECTOR data from DEMO/SEED data so the UI
// can tell the user which claims are live-verified vs curated demo entries.
// ---------------------------------------------------------------------------

export interface DataState {
  hasSeed: boolean;
  hasLive: boolean;
  seedRouteCount: number;
  liveRouteCount: number;
  liveProviders: string[];
}

export function getDataState(): DataState {
  ensureSeeded();
  let seedRouteCount = 0;
  let liveRouteCount = 0;
  const liveProviders = new Set<string>();
  for (const availability of getAvailability({ activeOnly: true })) {
    if (availability.dataOrigin === "live_collector") {
      liveRouteCount += 1;
      liveProviders.add(availability.providerId);
    } else if (availability.dataOrigin === "seed") {
      seedRouteCount += 1;
    }
  }
  return {
    hasSeed: seedRouteCount > 0,
    hasLive: liveRouteCount > 0,
    seedRouteCount,
    liveRouteCount,
    liveProviders: [...liveProviders],
  };
}

// ---------------------------------------------------------------------------
// Collector run history (for multi-provider debugging)
// ---------------------------------------------------------------------------

export interface CollectorRunRow {
  id: string;
  collector: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  dry_run: number;
  models_discovered: number;
  free_models: number;
  models_added: number;
  models_changed: number;
  models_removed: number;
  free_routes_added: number;
  free_routes_removed: number;
  error_count: number;
  warning_count: number;
  error_message: string | null;
  summary: string | null;
}

function rowToCollectorRun(row: SqlRow): CollectorRunRow {
  return {
    id: text(row.id),
    collector: text(row.collector),
    started_at: text(row.started_at),
    finished_at: nullableText(row.finished_at),
    status: text(row.status),
    dry_run: numberOrZero(row.dry_run),
    models_discovered: numberOrZero(row.models_discovered),
    free_models: numberOrZero(row.free_models),
    models_added: numberOrZero(row.models_added),
    models_changed: numberOrZero(row.models_changed),
    models_removed: numberOrZero(row.models_removed),
    free_routes_added: numberOrZero(row.free_routes_added),
    free_routes_removed: numberOrZero(row.free_routes_removed),
    error_count: numberOrZero(row.error_count),
    warning_count: numberOrZero(row.warning_count),
    error_message: nullableText(row.error_message),
    summary: nullableText(row.summary),
  };
}

export function getLastCollectorRuns(limit = 20): CollectorRunRow[] {
  ensureSeeded();
  const db = getDb();
  return db.prepare("SELECT * FROM collector_runs ORDER BY started_at DESC LIMIT ?")
    .all(limit).map(rowToCollectorRun);
}

export function getLatestCollectorFreshnessRuns() {
  ensureSeeded();
  return getLatestCollectorFreshness();
}

export function getDashboardStats(): DashboardStats {
  const views = getModelViews().filter((m) => m.freeRouteCount > 0);
  const providers = getAllProviders();
  const freeApiProviders = providers.filter((p) => p.hasFreeTier || p.freeCreditsAmount).length;
  const harnesses = getAllHarnesses();

  const hcAll = getHarnessCompat();
  const harnessFreeModelIds = new Set(hcAll.filter((h) => h.freeStatus === "free").map((h) => h.modelId));
  const harnessFreeModels = views.filter((v) => harnessFreeModelIds.has(v.id)).length;

  // Keep maintenance audit rows from pushing real route transitions out of the
  // latest-50 activity window shown on the dashboard.
  const changes = getChanges(500)
    .filter((change) => change.fieldChanged !== "listing_deactivated")
    .slice(0, 50);
  const isRecent = (d: string) => Date.now() - new Date(d).getTime() < 120 * 86400000;
  const newlyFree = changes.filter((c) => isRecent(c.detectedAt) && (c.fieldChanged === "added" || (c.fieldChanged === "status_change" && /free|limited|tier/i.test(c.newValue ?? ""))));
  const recentlyRemoved = changes.filter((c) => isRecent(c.detectedAt) && (c.fieldChanged === "removed" || (c.fieldChanged === "status_change" && /unavailable/i.test(c.newValue ?? ""))));

  const queue = getVerificationQueue();
  const issues = detectContradictions();
  
  const activeAvail = getAvailability({ activeOnly: true });
  const liveCount = activeAvail.filter((a) => a.collectionMode === "live").length;
  const frozenCount = activeAvail.filter((a) => a.collectionMode === "frozen").length;
  const seedCount = activeAvail.filter((a) => a.collectionMode === "seed").length;

  const alerts: DashboardStats["alerts"] = [];
  if (frozenCount > 0) alerts.push({ level: "seed", text: `${frozenCount} free routes are frozen collector fallback — not live-verified.`, href: "/admin" });
  if (seedCount > 0) alerts.push({ level: "seed", text: `${seedCount} free routes are curated demo/seed data — not live-verified.`, href: "/admin" });
  const staleCount = getStaleCount();
  if (staleCount) alerts.push({ level: "warn", text: `${staleCount} verified route(s) haven't been re-checked in ${STALE_THRESHOLD_DAYS}+ days.`, href: "/admin" });
  const unverified = views.filter((v) => v.bestConfidence === "unverified").length;
  if (unverified) alerts.push({ level: "info", text: `${unverified} free routes are marked unverified — verify before relying.` });
  if (issues.length) alerts.push({ level: "warn", text: `${issues.length} actionable data-quality issue(s) detected.`, href: "/admin" });

  return {
    totalFreeModels: views.length,
    totalProviders: providers.length,
    totalHarnesses: harnesses.length,
    freeApiProviders,
    harnessFreeModels,
    newlyFree,
    recentlyRemoved,
    alerts,
    needsVerificationCount: queue.length,
    contradictionCount: issues.length,
    seedCount,
    staleCount,
  };
}
