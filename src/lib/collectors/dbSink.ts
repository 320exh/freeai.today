import { getDb, withTransaction } from "../db";
import {
  OPENROUTER_PROVIDER_ID,
  OPENROUTER_SOURCE_ID,
  OPENROUTER_SOURCE_URL,
  type NormalizedModelRow,
  type NormalizedAvailabilityRow,
} from "./openrouter";
import {
  GEMINI_PROVIDER_ID,
  GEMINI_SOURCE_IDS,
  GEMINI_SOURCE_CATALOG_URL,
  GEMINI_SOURCE_CATALOG_API_URL,
  GEMINI_SOURCE_PRICING_URL,
  GEMINI_SOURCE_DEPRECATIONS_URL,
  GEMINI_SOURCE_RATELIMITS_URL,
  GEMINI_SOURCE_BILLING_URL,
  type GeminiSourceIds,
} from "./gemini";
import {
  GROQ_PROVIDER_ID,
  GROQ_CATALOG_API_URL,
  GROQ_SOURCE_CATALOG_API_ID,
  GROQ_SOURCE_MODELS_ID,
  GROQ_SOURCE_MODELS_URL,
  GROQ_SOURCE_PRICING_ID,
  GROQ_SOURCE_PRICING_URL,
  GROQ_SOURCE_RATELIMITS_ID,
  GROQ_SOURCE_RATELIMITS_URL,
} from "./groq";
import {
  SAMBANOVA_PROVIDER_ID,
  SAMBANOVA_MODELS_API_URL,
  SAMBANOVA_MODELS_DOC_URL,
  SAMBANOVA_RATE_LIMITS_URL,
  SAMBANOVA_SOURCE_API_ID,
  SAMBANOVA_SOURCE_MODELS_ID,
  SAMBANOVA_SOURCE_RATELIMITS_ID,
} from "./sambanova";
import type { CollectorSink, NormalizedAvailability, CollectorResult } from "./types";
import type {
  ClaimEvidenceObservation,
  VerificationConfidence,
  CollectionMode,
} from "../types";
import { invalidateRouteCache } from "../intelligence";
import { isArchivedGoogleGeminiAliasRoute } from "../gemini-alias-archive";

function j(v: unknown): string | null {
  if (v == null || (Array.isArray(v) && v.length === 0)) return null;
  if (Array.isArray(v) || typeof v === "object") return JSON.stringify(v);
  return String(v);
}
function bool(v: boolean | null | undefined): number {
  return v ? 1 : 0;
}

function rowText(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function rowNullableText(value: unknown): string | null {
  return value == null ? null : rowText(value);
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalJsonValue(entry)]),
    );
  }
  return value;
}

// Confidence ordering for provenance preservation (Decision 3, §14c): a collector
// must never downgrade an existing human-attested confidence.
const CONF_RANK: Record<string, number> = { verified: 4, likely: 3, unverified: 2, stale: 1 };
function maxConfidence(a: string, b: string): string {
  return (CONF_RANK[a] ?? 0) >= (CONF_RANK[b] ?? 0) ? a : b;
}

/**
 * The ONLY place collector output is written to the database. Implements the
 * shared `CollectorSink` contract (so the generic orchestrator still works)
 * and exposes richer, provider-aware upserts used by `runOpenRouterCollector`.
 *
 * Every write:
 *   - stamps `data_origin = 'live_collector'` for seed/live rows, but PRESERVES an
 *     existing `production` (admin-verified) `data_origin` and `verified_by`
 *   - sets `verification_confidence` to the HIGHER of the existing and collector
 *     confidence (never downgrades a human-verified `verified` to auto `likely`)
 *   - refreshes `last_verified_at` = today (the live "last checked" timestamp)
 *   - appends `verification_history` + `change_history` ONLY when something
 *     actually changed (so repeated runs are idempotent — no duplicates, no
 *     spurious history rows)
 *   - links every free route to the canonical OpenRouter API source
 *   - on disappearance, marks the route removed/unavailable rather than deleting
 */
export class DbCollectorSink implements CollectorSink {
  private readonly now: Date;
  private readonly today: string;
  private readonly nowIso: string;

  constructor(now: Date = new Date()) {
    this.now = now;
    this.today = now.toISOString().slice(0, 10);
    this.nowIso = now.toISOString();
  }

  private uid(prefix: string): string {
    return `${prefix}-${this.now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private recordChange(params: {
    entityType: string;
    entityId: string;
    fieldChanged: string;
    oldValue?: string | null;
    newValue?: string | null;
    changeSource?: string;
    sourceUrl?: string | null;
    notes?: string | null;
    verifiedBy?: string | null;
  }): void {
    const db = getDb();
    db.prepare(
      `INSERT OR IGNORE INTO change_history
       (id, entity_type, entity_id, field_changed, old_value, new_value, change_source, source_url, detected_at, verified_at, verified_by, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      this.uid("chg"),
      params.entityType,
      params.entityId,
      params.fieldChanged,
      params.oldValue ?? null,
      params.newValue ?? null,
      params.changeSource ?? "automated",
      params.sourceUrl ?? null,
      this.today,
      params.verifiedBy ? this.today : null,
      params.verifiedBy ?? null,
      params.notes ?? null
    );
  }

  private appendVerificationHistory(params: {
    availabilityId: string;
    modelId: string | null;
    providerId: string | null;
    verifiedBy: string | null;
    previousConf?: string | null;
    previousStatus?: string | null;
    newConf?: string | null;
    newStatus?: string | null;
    notes?: string | null;
  }): void {
    const db = getDb();
    db.prepare(
      `INSERT OR IGNORE INTO verification_history
       (id, availability_id, model_id, provider_id, verified_by, verified_at, previous_confidence, previous_status, new_confidence, new_status, source_ids, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      this.uid("vh"),
      params.availabilityId,
      params.modelId,
      params.providerId,
      params.verifiedBy,
      this.today,
      params.previousConf ?? null,
      params.previousStatus ?? null,
      params.newConf ?? null,
      params.newStatus ?? null,
      null,
      params.notes ?? null
    );
  }

  ensureProvider(): void {
    const db = getDb();
    db.prepare(
      `INSERT OR IGNORE INTO providers
       (id, name, category, website_url, api_docs_url, pricing_url, has_free_tier,
        requires_payment_method, requires_signup, status, data_origin, verification_confidence, last_verified_at)
       VALUES (?, 'OpenRouter', 'aggregator', 'https://openrouter.ai', 'https://openrouter.ai/docs',
        'https://openrouter.ai/models', 1, 0, 1, 'available', 'live_collector', 'likely', ?)`
    ).run(OPENROUTER_PROVIDER_ID, this.today);
    db.prepare(
      `UPDATE providers SET name='OpenRouter', category='aggregator', website_url='https://openrouter.ai',
        api_docs_url='https://openrouter.ai/docs', pricing_url='https://openrouter.ai/models',
        has_free_tier=1, requires_payment_method=0, requires_signup=1, status='available',
        data_origin='live_collector', verification_confidence='likely', last_verified_at=?
       WHERE id=?`
    ).run(this.today, OPENROUTER_PROVIDER_ID);
  }

  ensureSource(): string {
    const db = getDb();
    db.prepare(
      `INSERT INTO sources
        (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
       VALUES (?, ?, 'OpenRouter Models API', 'official_docs', ?, 1, 'verified', ?, ?,
        'Authoritative live catalog used by the OpenRouter collector (GET /api/v1/models).')
       ON CONFLICT(url) DO UPDATE SET last_checked_at=excluded.last_checked_at, date_last_checked=excluded.date_last_checked`
    ).run(OPENROUTER_SOURCE_ID, OPENROUTER_SOURCE_URL, OPENROUTER_PROVIDER_ID, this.today, this.today);
    return OPENROUTER_SOURCE_ID;
  }

  linkSource(availabilityId: string, sourceId: string): void {
    const db = getDb();
    db.prepare(
      "INSERT OR IGNORE INTO availability_sources (availability_id, source_id, role) VALUES (?, ?, 'evidence')"
    ).run(availabilityId, sourceId);
  }

  linkSources(availabilityId: string, sourceIds: string[]): void {
    for (const sid of sourceIds) this.linkSource(availabilityId, sid);
  }

  private recordClaims(
    availabilityId: string,
    observations: ClaimEvidenceObservation[],
    sourceId: string,
  ): void {
    const db = getDb();
    const current = db.prepare(
      "SELECT value_json, source_id, source_url FROM availability_claim_evidence WHERE availability_id = ? AND claim_key = ?",
    );
    const history = db.prepare(
      `INSERT INTO availability_claim_evidence_history
        (id, availability_id, claim_key, previous_value_json, new_value_json, source_id, source_url, observed_at, confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const upsert = db.prepare(
      `INSERT INTO availability_claim_evidence
        (availability_id, claim_key, value_json, source_id, source_url, source_title, observed_at, freshness_ttl_ms, confidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(availability_id, claim_key) DO UPDATE SET
         value_json=excluded.value_json,
         source_id=excluded.source_id,
         source_url=excluded.source_url,
         source_title=excluded.source_title,
         observed_at=excluded.observed_at,
         freshness_ttl_ms=excluded.freshness_ttl_ms,
         confidence=excluded.confidence`,
    );

    for (const observation of observations) {
      const valueJson = JSON.stringify(canonicalJsonValue(observation.value)) ?? "null";
      const evidenceSourceId = observation.sourceId ?? sourceId;
      const sourceUrl = observation.sourceUrl ?? OPENROUTER_SOURCE_URL;
      const sourceTitle = observation.sourceTitle ?? "OpenRouter Models API";
      const observedAt = observation.observedAt ?? this.nowIso;
      const confidence = observation.confidence ?? "likely";
      const previous = current.get(availabilityId, observation.claimKey) as
        | { value_json: string; source_id: string | null; source_url: string }
        | undefined;

      if (
        !previous ||
        previous.value_json !== valueJson ||
        previous.source_id !== evidenceSourceId ||
        previous.source_url !== sourceUrl
      ) {
        history.run(
          this.uid("claim"),
          availabilityId,
          observation.claimKey,
          previous?.value_json ?? null,
          valueJson,
          evidenceSourceId,
          sourceUrl,
          observedAt,
          confidence,
        );
      }
      upsert.run(
        availabilityId,
        observation.claimKey,
        valueJson,
        evidenceSourceId,
        sourceUrl,
        sourceTitle,
        observedAt,
        observation.freshnessTtlMs,
        confidence,
      );
    }
  }

  recordClaimEvidence(
    availabilityId: string,
    observations: ClaimEvidenceObservation[],
    sourceId: string,
    linkedSourceIds: string[] = [],
  ): boolean {
    return withTransaction(() => {
      const exists = getDb()
        .prepare("SELECT 1 AS found FROM availability WHERE id = ?")
        .get(availabilityId);
      if (!exists) return false;
      this.linkSources(availabilityId, linkedSourceIds);
      this.recordClaims(availabilityId, observations, sourceId);
      return true;
    });
  }

  ensureGeminiProvider(): void {
    const db = getDb();
    db.prepare(
      `INSERT OR IGNORE INTO providers
        (id, name, category, website_url, api_docs_url, pricing_url, has_free_tier,
         requires_payment_method, requires_signup, status, data_origin, verification_confidence, last_verified_at)
        VALUES (?, 'Google Gemini / AI Studio', 'direct_api', 'https://aistudio.google.com', 'https://ai.google.dev/gemini-api/docs',
         'https://ai.google.dev/gemini-api/docs/pricing', 1, 0, 1, 'available', 'live_collector', 'likely', ?)`
    ).run(GEMINI_PROVIDER_ID, this.today);
    db.prepare(
      `UPDATE providers SET name='Google Gemini / AI Studio', category='direct_api', website_url='https://aistudio.google.com',
        api_docs_url='https://ai.google.dev/gemini-api/docs', pricing_url='https://ai.google.dev/gemini-api/docs/pricing',
        has_free_tier=1, requires_payment_method=0, requires_signup=1, status='available',
        data_origin='live_collector', verification_confidence='likely', last_verified_at=?
       WHERE id=?`
    ).run(this.today, GEMINI_PROVIDER_ID);
  }

  ensureGeminiSources(): GeminiSourceIds {
    const db = getDb();
    const ensure = (
      id: string,
      url: string,
      title: string,
      notes: string,
      sourceType: "official_docs" | "official_api" = "official_docs",
    ): string => {
      const byId = db.prepare("SELECT id, url FROM sources WHERE id = ?").get(id) as
        | { id: string; url: string }
        | undefined;

      if (byId?.url === url) {
        db.prepare(
          "UPDATE sources SET date_last_checked = ?, last_checked_at = ? WHERE id = ?",
        ).run(this.today, this.today, id);
        return id;
      }

      if (byId) {
        // Update the existing row in place when the URL is free. Keeping its ID
        // preserves availability links and claim-history references. OR IGNORE
        // ensures a URL already owned by another row is never replaced.
        db.prepare(
          `UPDATE OR IGNORE sources
              SET url = ?, date_last_checked = ?, last_checked_at = ?
            WHERE id = ?`,
        ).run(url, this.today, this.today, id);
      } else {
        db.prepare(
          `INSERT OR IGNORE INTO sources
            (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
           VALUES (?, ?, ?, ?, ?, 1, 'verified', ?, ?, ?)`,
        ).run(id, url, title, sourceType, GEMINI_PROVIDER_ID, this.today, this.today, notes);
      }

      // If the URL is already registered under a different ID, use that row
      // without changing its metadata. New evidence can reference the current
      // URL owner while all pre-existing source references remain untouched.
      const byUrl = db.prepare("SELECT id FROM sources WHERE url = ?").get(url) as
        | { id: string }
        | undefined;
      if (byUrl) return byUrl.id;

      const retainedById = db.prepare("SELECT id FROM sources WHERE id = ?").get(id) as
        | { id: string }
        | undefined;
      if (retainedById) return retainedById.id;

      throw new Error(`Unable to register Gemini source ${id} without replacing an existing source.`);
    };

    return withTransaction(() => ({
      catalog: ensure(
        GEMINI_SOURCE_IDS.catalog,
        GEMINI_SOURCE_CATALOG_URL,
        "Gemini API — Models",
        "Official public model documentation and lifecycle notes.",
      ),
      catalogApi: ensure(
        GEMINI_SOURCE_IDS.catalogApi,
        GEMINI_SOURCE_CATALOG_API_URL,
        "Gemini API — models.list",
        "Exact IDs returned by the authenticated API catalog request; a listing is not proof of project eligibility or successful inference.",
        "official_api",
      ),
      pricing: ensure(
        GEMINI_SOURCE_IDS.pricing,
        GEMINI_SOURCE_PRICING_URL,
        "Gemini API — Pricing",
        "Authoritative free-of-charge tier pricing.",
      ),
      deprecations: ensure(
        GEMINI_SOURCE_IDS.deprecations,
        GEMINI_SOURCE_DEPRECATIONS_URL,
        "Gemini API — Deprecations",
        "Official lifecycle, replacement, API alias, and shutdown notices.",
      ),
      rateLimits: ensure(
        GEMINI_SOURCE_IDS.rateLimits,
        GEMINI_SOURCE_RATELIMITS_URL,
        "Gemini API — Rate limits",
        "Per-model token-rate limits; RPM/RPD are dynamic per usage tier.",
      ),
      billing: ensure(
        GEMINI_SOURCE_IDS.billing,
        GEMINI_SOURCE_BILLING_URL,
        "Gemini API — Billing",
        "Free tier requires no credit card.",
      ),
    }));
  }

  ensureGroqProvider(): void {
    const db = getDb();
    db.prepare(
      `INSERT OR IGNORE INTO providers
        (id, name, category, website_url, api_docs_url, pricing_url, has_free_tier,
         requires_payment_method, requires_signup, status, data_origin, verification_confidence, last_verified_at)
         VALUES (?, 'Groq', 'direct_api', 'https://groq.com', 'https://console.groq.com/docs',
          'https://groq.com/pricing', 1, NULL, 1, 'available', 'live_collector', 'likely', ?)`
    ).run(GROQ_PROVIDER_ID, this.today);
    db.prepare(
      `UPDATE providers SET name='Groq', category='direct_api', website_url='https://groq.com',
        api_docs_url='https://console.groq.com/docs', pricing_url='https://groq.com/pricing',
         has_free_tier=1, requires_payment_method=NULL, requires_signup=1, status='available',
        data_origin='live_collector', verification_confidence='likely', last_verified_at=?
       WHERE id=?`
    ).run(this.today, GROQ_PROVIDER_ID);
  }

  ensureGroqSources(): [string, string, string, string] {
    const db = getDb();
    const ensure = (
      id: string,
      url: string,
      title: string,
      notes: string,
      sourceType: "official_docs" | "official_api" = "official_docs",
    ) => {
      db.prepare(
        `INSERT INTO sources
          (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
         VALUES (?, ?, ?, ?, ?, 1, 'verified', ?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET last_checked_at=excluded.last_checked_at, date_last_checked=excluded.date_last_checked`
      ).run(id, url, title, sourceType, GROQ_PROVIDER_ID, this.today, this.today, notes);
    };
    ensure(GROQ_SOURCE_MODELS_ID, GROQ_SOURCE_MODELS_URL, "Groq — Models", "Authoritative model list (https://console.groq.com/docs/models).");
    ensure(
      GROQ_SOURCE_CATALOG_API_ID,
      GROQ_CATALOG_API_URL,
      "Groq — Models API",
      "Exact model IDs and active catalog observations (GET /openai/v1/models).",
      "official_api",
    );
    ensure(GROQ_SOURCE_PRICING_ID, GROQ_SOURCE_PRICING_URL, "Groq — Pricing", "Authoritative free-tier / paid pricing.");
    ensure(GROQ_SOURCE_RATELIMITS_ID, GROQ_SOURCE_RATELIMITS_URL, "Groq — Rate limits", "Per-model free-tier rate limits (RPM/TPM/RPD).");
    return [GROQ_SOURCE_MODELS_ID, GROQ_SOURCE_PRICING_ID, GROQ_SOURCE_RATELIMITS_ID, GROQ_SOURCE_CATALOG_API_ID];
  }

  ensureSambaNovaProvider(): void {
    const db = getDb();
    const existing = db.prepare("SELECT data_origin FROM providers WHERE id = ?")
      .get(SAMBANOVA_PROVIDER_ID) as { data_origin?: string } | undefined;
    if (existing?.data_origin === "production") return;

    db.prepare(
      `INSERT OR IGNORE INTO providers
        (id, name, category, website_url, api_docs_url, pricing_url, has_free_tier,
         requires_payment_method, requires_signup, status, terms_restrictions, data_origin,
         verification_confidence, last_verified_at)
       VALUES (?, 'SambaNova Cloud', 'direct_api', 'https://sambanova.ai',
         'https://docs.sambanova.ai/docs/en/get-started/quickstart.md',
         ?, 1, NULL, 1, 'limited',
         'Free Tier models are Preview/evaluation-only, not for production, and may be removed at short notice.',
         'live_collector', 'likely', ?)`
    ).run(SAMBANOVA_PROVIDER_ID, SAMBANOVA_RATE_LIMITS_URL, this.today);
    db.prepare(
       `UPDATE providers SET name='SambaNova Cloud', category='direct_api', website_url='https://sambanova.ai',
         api_docs_url='https://docs.sambanova.ai/docs/en/get-started/quickstart.md', pricing_url=?,
         has_free_tier=1, requires_payment_method=NULL, requires_signup=1, status='limited',
         terms_restrictions='Free Tier models are Preview/evaluation-only, not for production, and may be removed at short notice.',
         data_origin='live_collector', verification_confidence='likely', last_verified_at=?
       WHERE id=?`
    ).run(SAMBANOVA_RATE_LIMITS_URL, this.today, SAMBANOVA_PROVIDER_ID);
  }

  ensureSambaNovaSources(): [string, string, string] {
    const db = getDb();
    const ensure = (
      id: string,
      url: string,
      title: string,
      notes: string,
      sourceType: "official_docs" | "official_api" = "official_docs",
    ) => {
      db.prepare(
        `INSERT INTO sources
          (id, url, title, source_type, provider_id, is_verified, reliability, date_last_checked, last_checked_at, notes)
         VALUES (?, ?, ?, ?, ?, 1, 'verified', ?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET last_checked_at=excluded.last_checked_at,
           date_last_checked=excluded.date_last_checked, title=excluded.title,
           source_type=excluded.source_type, notes=excluded.notes`
      ).run(id, url, title, sourceType, SAMBANOVA_PROVIDER_ID, this.today, this.today, notes);
    };
    ensure(
      SAMBANOVA_SOURCE_MODELS_ID,
      SAMBANOVA_MODELS_DOC_URL,
      "SambaNova Cloud — Models",
      "Official SambaCloud model inventory, Preview/evaluation restrictions, and capacity/removal notice.",
    );
    ensure(
      SAMBANOVA_SOURCE_API_ID,
      SAMBANOVA_MODELS_API_URL,
      "SambaNova Cloud — authenticated account catalog",
      "Account-scoped authenticated GET /v1/models; no account identifiers, tier, or payment details are stored in public evidence.",
      "official_api",
    );
    ensure(
      SAMBANOVA_SOURCE_RATELIMITS_ID,
      SAMBANOVA_RATE_LIMITS_URL,
      "SambaNova Cloud — Free Tier rate limits",
      "Published Free Tier model membership and per-model RPM, RPD, and TPD (tokens/day); not account-specific quotas or per-token pricing.",
    );
    return [
      SAMBANOVA_SOURCE_MODELS_ID,
      SAMBANOVA_SOURCE_API_ID,
      SAMBANOVA_SOURCE_RATELIMITS_ID,
    ];
  }

  upsertModelRow(
    m: NormalizedModelRow,
    opts?: { sourceUrl?: string; sourceNotes?: string }
  ): { added: boolean; changed: boolean; changedFields: string[] } {
    return withTransaction(() => {
    const db = getDb();
    const existing = db.prepare("SELECT * FROM models WHERE id = ?").get(m.id);
    if (!existing) {
      const cols = [
        "id", "name", "provider_id", "family", "version", "release_date", "context_window", "max_output_tokens",
        "input_modalities", "output_modalities", "vision_support", "tool_calling", "structured_output",
        "reasoning_support", "coding_capability", "is_open_source", "license", "official_page_url", "documentation_url", "description",
      ];
      const params = [
        m.id, m.name, m.providerId, m.family, m.version, m.releaseDate, m.contextWindow, m.maxOutputTokens,
        j(m.inputModalities), j(m.outputModalities), bool(m.visionSupport), bool(m.toolCalling),
        bool(m.structuredOutput), bool(m.reasoningSupport), null, bool(m.isOpenSource), null,
        m.officialPageUrl, null, m.description,
      ];
      db.prepare(`INSERT INTO models (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...params);
      invalidateRouteCache();
      return { added: true, changed: false, changedFields: [] };
    }

    const changes: string[] = [];
    const modelPropertyByField: Record<string, keyof NormalizedModelRow> = {
      context_window: "contextWindow",
      max_output_tokens: "maxOutputTokens",
      name: "name",
      input_modalities: "inputModalities",
      output_modalities: "outputModalities",
      vision_support: "visionSupport",
      tool_calling: "toolCalling",
      structured_output: "structuredOutput",
      reasoning_support: "reasoningSupport",
      description: "description",
      official_page_url: "officialPageUrl",
    };
    const cmp = (field: string, a: unknown, b: unknown) => {
      const av = a == null ? null : String(a);
      const bv = b == null ? null : String(b);
      if (av !== bv) changes.push(field);
    };
    cmp("context_window", existing.context_window, m.contextWindow);
    cmp("max_output_tokens", existing.max_output_tokens, m.maxOutputTokens);
    cmp("name", existing.name, m.name);
    cmp("input_modalities", existing.input_modalities, j(m.inputModalities));
    cmp("output_modalities", existing.output_modalities, j(m.outputModalities));
    cmp("vision_support", existing.vision_support, bool(m.visionSupport));
    cmp("tool_calling", existing.tool_calling, bool(m.toolCalling));
    cmp("structured_output", existing.structured_output, bool(m.structuredOutput));
    cmp("reasoning_support", existing.reasoning_support, bool(m.reasoningSupport));
    cmp("description", existing.description, m.description);
    cmp("official_page_url", existing.official_page_url, m.officialPageUrl);

    if (changes.length === 0) {
      db.prepare("UPDATE models SET provider_id = ?, family = ? WHERE id = ?").run(m.providerId, m.family, m.id);
      return { added: false, changed: false, changedFields: [] };
    }

    db.prepare(
      `UPDATE models SET name=?, provider_id=?, family=?, version=?, release_date=?, context_window=?,
        max_output_tokens=?, input_modalities=?, output_modalities=?, vision_support=?, tool_calling=?,
        structured_output=?, reasoning_support=?, is_open_source=?, official_page_url=?, description=?
       WHERE id=?`
    ).run(
      m.name, m.providerId, m.family, m.version, m.releaseDate, m.contextWindow, m.maxOutputTokens,
      j(m.inputModalities), j(m.outputModalities), bool(m.visionSupport), bool(m.toolCalling),
      bool(m.structuredOutput), bool(m.reasoningSupport), bool(m.isOpenSource), m.officialPageUrl, m.description, m.id
    );

    for (const field of changes) {
      this.recordChange({
        entityType: "model",
        entityId: m.id,
        fieldChanged: field,
        oldValue: String(existing[field] ?? ""),
        newValue: String(m[modelPropertyByField[field]] ?? ""),
        changeSource: "automated",
        sourceUrl: opts?.sourceUrl ?? OPENROUTER_SOURCE_URL,
        notes: opts?.sourceNotes ?? "Changed in OpenRouter catalog during live collection.",
      });
    }
    invalidateRouteCache();
    return { added: false, changed: true, changedFields: changes };
    });
  }

  upsertAvailabilityRow(
    a: NormalizedAvailabilityRow,
    sourceId: string,
    claimObservations: ClaimEvidenceObservation[] = [],
  ): {
    added: boolean;
    changed: boolean;
    reactivated: boolean;
  } {
    return withTransaction(() => {
    const db = getDb();
    const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(a.id);

    // Provenance preservation (Decision 3, §14c): never downgrade an existing
    // human-attested (`production`) row, and never lower its confidence.
    const isProduction = !!existing && existing.data_origin === "production";
    const effDataOrigin = isProduction ? "production" : "live_collector";
    const effMethod = isProduction ? (rowNullableText(existing.verification_method) ?? "manual") : "collector";
    const effConfidence: VerificationConfidence = existing
      ? (maxConfidence(rowText(existing.verification_confidence), a.confidence) as VerificationConfidence)
      : a.confidence;
    // Collection mode: for new rows, use the collector's mode; for existing production rows, preserve mode.
    const existingCollectionMode =
      (existing?.collection_mode as CollectionMode | null) ?? "live";
    const effCollectionMode = existing
      ? isProduction
        ? existingCollectionMode
        : a.collectionMode ?? existingCollectionMode
      : a.collectionMode ?? "live";

    if (!existing) {
      const cols = [
        "id", "model_id", "provider_id", "harness_id", "access_type", "free_quota_value", "free_quota_unit", "free_quota_period",
        "rate_limit_rpm", "rate_limit_tpm", "daily_limit", "monthly_limit", "input_price_per_million", "output_price_per_million",
        "currency", "requires_api_key", "requires_payment_method", "payment_requirement_known", "requires_signup", "geographic_restrictions", "api_format",
        "custom_endpoint_url", "status", "is_active", "source_url", "source_title", "source_type", "last_verified_at",
        "verification_method", "verification_confidence", "verification_notes", "data_origin", "collection_mode", "expires_at", "verified_by",
      ];
      const params = [
        a.id, a.modelId, a.providerId, null, a.accessType,
        a.freeQuotaValue ?? null, a.freeQuotaUnit ?? null, a.freeQuotaPeriod ?? null,
        a.rateLimitRpm ?? null, a.rateLimitTpm ?? null, a.dailyLimit ?? null, a.monthlyLimit ?? null,
        a.inputPricePerMillion, a.outputPricePerMillion, "USD", bool(a.requiresApiKey), bool(a.requiresPaymentMethod),
        bool(a.paymentRequirementKnown ?? false), bool(a.requiresSignup), null, a.apiFormat, null, a.status, 1, a.sourceUrl, a.sourceTitle, "official_docs",
        this.today, "collector", effConfidence, a.free.reason ?? "Imported by live collector.", effDataOrigin, effCollectionMode, a.expiresAt, null,
      ];
      db.prepare(`INSERT INTO availability (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...params);
      this.recordChange({
        entityType: "availability",
        entityId: a.id,
        fieldChanged: "added",
        oldValue: null,
        newValue: `${a.accessType}/${a.status}`,
        changeSource: "automated",
        sourceUrl: a.sourceUrl,
        notes: `Free route discovered via live collector. ${a.free.reason}`,
      });
      this.appendVerificationHistory({
        availabilityId: a.id,
        modelId: a.modelId,
        providerId: a.providerId,
        verifiedBy: `collector:${a.providerId}`,
        newConf: effConfidence,
        newStatus: a.status,
        notes: "Initial import by live collector.",
      });
      this.linkSource(a.id, sourceId);
      this.recordClaims(a.id, claimObservations, sourceId);
      invalidateRouteCache();
      return { added: true, changed: false, reactivated: false };
    }

    const changes: string[] = [];
    const cmp = (field: string, a: unknown, b: unknown) => {
      const av = a == null ? null : String(a);
      const bv = b == null ? null : String(b);
      if (av !== bv) changes.push(field);
    };
    // Automated observations may refresh a production row's claim-evidence
    // history, but must not replace fields or review notes that were human
    // attested on that row.
    const effStatus = isProduction ? existing.status : a.status;
    const effAccessType = isProduction ? existing.access_type : a.accessType;
    const effFreeQuotaValue = isProduction ? existing.free_quota_value : a.freeQuotaValue ?? null;
    const effFreeQuotaUnit = isProduction ? existing.free_quota_unit : a.freeQuotaUnit ?? null;
    const effFreeQuotaPeriod = isProduction ? existing.free_quota_period : a.freeQuotaPeriod ?? null;
    const effRequiresPaymentMethod = isProduction
      ? existing.requires_payment_method
      : bool(a.requiresPaymentMethod);
    const effPaymentRequirementKnown = isProduction
      ? existing.payment_requirement_known
      : bool(a.paymentRequirementKnown ?? false);
    const effInputPrice = isProduction ? existing.input_price_per_million : a.inputPricePerMillion;
    const effOutputPrice = isProduction ? existing.output_price_per_million : a.outputPricePerMillion;
    const effRateLimitRpm = isProduction ? existing.rate_limit_rpm : a.rateLimitRpm ?? null;
    const effRateLimitTpm = isProduction ? existing.rate_limit_tpm : a.rateLimitTpm ?? null;
    const effDailyLimit = isProduction ? existing.daily_limit : a.dailyLimit ?? null;
    const effMonthlyLimit = isProduction ? existing.monthly_limit : a.monthlyLimit ?? null;
    const effExpiresAt = isProduction ? existing.expires_at ?? null : a.expiresAt ?? null;
    const effSourceUrl = isProduction ? existing.source_url : a.sourceUrl;
    const effSourceTitle = isProduction ? existing.source_title : a.sourceTitle;
    const effSourceType = isProduction ? existing.source_type : a.sourceType;
    const effLastVerifiedAt = isProduction ? existing.last_verified_at : this.today;
    const effIsActive = isProduction ? existing.is_active : 1;

    cmp("status", existing.status, effStatus);
    cmp("access_type", existing.access_type, effAccessType);
    cmp("free_quota_value", existing.free_quota_value, effFreeQuotaValue);
    cmp("free_quota_unit", existing.free_quota_unit, effFreeQuotaUnit);
    cmp("free_quota_period", existing.free_quota_period, effFreeQuotaPeriod);
    cmp("collection_mode", existing.collection_mode, effCollectionMode);
    cmp("verification_confidence", existing.verification_confidence, effConfidence);
    cmp("requires_payment_method", existing.requires_payment_method, effRequiresPaymentMethod);
    cmp("payment_requirement_known", existing.payment_requirement_known, effPaymentRequirementKnown);
    cmp("input_price_per_million", existing.input_price_per_million, effInputPrice);
    cmp("output_price_per_million", existing.output_price_per_million, effOutputPrice);
    cmp("rate_limit_rpm", existing.rate_limit_rpm, effRateLimitRpm);
    cmp("rate_limit_tpm", existing.rate_limit_tpm, effRateLimitTpm);
    cmp("daily_limit", existing.daily_limit, effDailyLimit);
    cmp("monthly_limit", existing.monthly_limit, effMonthlyLimit);
    cmp("expires_at", existing.expires_at ?? null, effExpiresAt);

    const wasActive = existing.is_active === 1;
    const reactivated = !wasActive && !isProduction;

    // The standardized "why free" note is part of the canonical claim and must be
    // kept current on non-production rows (it embeds the last-checked date).
    // Human review notes on production rows are preserved verbatim.
    const wantNotes = isProduction
      ? existing.verification_notes ?? null
      : `${a.free.reason} (last checked ${this.today})`;
    const notesChanged = isProduction
      ? false
      : (existing.verification_notes ?? "") !== wantNotes;

    if (changes.length === 0 && !reactivated && !notesChanged) {
      if (!isProduction) {
        db.prepare("UPDATE availability SET last_verified_at = ? WHERE id = ?").run(this.today, a.id);
      }
      this.recordClaims(a.id, claimObservations, sourceId);
      return { added: false, changed: false, reactivated: false };
    }

    db.prepare(
      `UPDATE availability SET status=?, access_type=?, free_quota_value=?, free_quota_unit=?, free_quota_period=?,
        verification_confidence=?, requires_payment_method=?, payment_requirement_known=?,
        input_price_per_million=?, output_price_per_million=?, rate_limit_rpm=?, rate_limit_tpm=?, daily_limit=?, monthly_limit=?,
        source_url=?, source_title=?, source_type=?,
        expires_at=?, is_active=?, last_verified_at=?, verification_method=?,
        data_origin=?, collection_mode=?, verification_notes=?
       WHERE id=?`
     ).run(
       effStatus, effAccessType, effFreeQuotaValue, effFreeQuotaUnit, effFreeQuotaPeriod,
       effConfidence, effRequiresPaymentMethod, effPaymentRequirementKnown, effInputPrice,
       effOutputPrice, effRateLimitRpm, effRateLimitTpm, effDailyLimit, effMonthlyLimit,
       effSourceUrl, effSourceTitle, effSourceType, effExpiresAt, effIsActive, effLastVerifiedAt, effMethod, effDataOrigin,
       effCollectionMode, wantNotes, a.id
     );
    this.linkSource(a.id, sourceId);
    this.recordClaims(a.id, claimObservations, sourceId);

    // Only record change/verification history when an actual field changed or the
    // route was reactivated. A note-only refresh (e.g. updated "last checked" date)
    // must not generate spurious history rows.
    if (changes.length > 0 || reactivated) {
    if (reactivated) {
      this.recordChange({
        entityType: "availability",
        entityId: a.id,
        fieldChanged: "added",
        oldValue: `${existing.status ?? "unavailable"}/inactive`,
        newValue: `${a.accessType}/${a.status}`,
        changeSource: "automated",
        sourceUrl: a.sourceUrl,
        notes: "Free route re-appeared in the live catalog after being removed.",
      });
    } else {
      const hasRateLimitChange = changes.some((c) => c === "rate_limit_rpm" || c === "rate_limit_tpm" || c === "daily_limit" || c === "monthly_limit");
      const fieldLabel = changes.includes("status") || changes.includes("access_type") ? "status/access" : hasRateLimitChange ? "rate_limit" : changes.join(",");
      this.recordChange({
        entityType: "availability",
        entityId: a.id,
        fieldChanged: changes.includes("status") ? "status_change" : changes.includes("input_price_per_million") || changes.includes("output_price_per_million") ? "pricing_change" : hasRateLimitChange ? "rate_limit_change" : "updated",
        oldValue: `${existing.verification_confidence}/${existing.status}`,
        newValue: `${effConfidence}/${a.status}`,
        changeSource: "automated",
        sourceUrl: a.sourceUrl,
        notes: `Changed field(s): ${fieldLabel}.`,
      });
    }
      this.appendVerificationHistory({
        availabilityId: a.id,
        modelId: a.modelId,
        providerId: a.providerId,
        verifiedBy: `collector:${a.providerId}`,
        previousConf: rowNullableText(existing.verification_confidence),
        previousStatus: rowNullableText(existing.status),
        newConf: effConfidence,
        newStatus: a.status,
        notes: reactivated ? "Re-activated by live collector." : "Updated by live collector.",
      });
    }
    invalidateRouteCache();
    return { added: false, changed: changes.length > 0 || reactivated, reactivated };
    });
  }

  markRemoved(
    availabilityId: string,
    reason?: string,
    sourceUrl?: string,
    options: {
      status?: "unavailable" | "unknown";
      sourceId?: string;
      claimObservations?: ClaimEvidenceObservation[];
      linkedSourceIds?: string[];
    } = {},
  ): boolean {
    return withTransaction(() => {
    const db = getDb();
    const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
    if (!existing || existing.is_active !== 1) return false;
    const defaultReason = existing.provider_id === GEMINI_PROVIDER_ID
      ? "Model no longer present in the Gemini live catalog; availability is not confirmed."
      : existing.provider_id === SAMBANOVA_PROVIDER_ID
        ? "Model no longer present in the SambaNova live catalog."
        : "Model no longer present in the OpenRouter live catalog.";
    const note = reason ?? defaultReason;
    const status = options.status ?? "unavailable";
    // Provenance preservation (Decision 3, §14c): a human-verified (`production`)
    // route is still deactivated, but its attestation labels are kept.
    const isProduction = existing.data_origin === "production";
    const method = isProduction ? (rowNullableText(existing.verification_method) ?? "manual") : "collector";
    const origin = isProduction ? "production" : "live_collector";
    db.prepare(
      `UPDATE availability SET is_active=0, status=?, last_verified_at=?, verification_method=?,
        data_origin=?, verification_notes=?
        WHERE id=?`
    ).run(status, this.today, method, origin, note, availabilityId);
    this.recordChange({
      entityType: "availability",
      entityId: availabilityId,
      fieldChanged: status === "unavailable" ? "removed" : "free_route_withheld",
      oldValue: `${existing.verification_confidence}/${existing.status}`,
      newValue: status === "unavailable" ? "unavailable" : "unknown",
      changeSource: "automated",
      sourceUrl: sourceUrl ?? OPENROUTER_SOURCE_URL,
      notes: note,
    });
    this.appendVerificationHistory({
      availabilityId,
      modelId: rowNullableText(existing.model_id),
      providerId: rowNullableText(existing.provider_id),
      verifiedBy: `collector:${existing.provider_id}`,
      previousConf: rowNullableText(existing.verification_confidence),
      previousStatus: rowNullableText(existing.status),
      newConf: rowNullableText(existing.verification_confidence),
      newStatus: status,
      notes: note,
    });
    if (options.linkedSourceIds) this.linkSources(availabilityId, options.linkedSourceIds);
    if (options.claimObservations?.length) {
      this.recordClaims(availabilityId, options.claimObservations, options.sourceId ?? "");
    }
    invalidateRouteCache();
    return true;
    });
  }

  /** Deactivate an exact deprecated Google alias without treating it as unavailable. */
  archiveGeminiAliasRoute(availabilityId: string, reason: string): boolean {
    return withTransaction(() => {
      const db = getDb();
      const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
      if (
        !existing ||
        existing.is_active !== 1 ||
        !isArchivedGoogleGeminiAliasRoute({
          id: rowText(existing.id),
          modelId: rowText(existing.model_id),
          providerId: rowText(existing.provider_id),
        })
      ) {
        return false;
      }

      db.prepare("UPDATE availability SET is_active = 0 WHERE id = ?").run(availabilityId);
      this.recordChange({
        entityType: "availability",
        entityId: availabilityId,
        fieldChanged: "archived",
        oldValue: rowText(existing.status),
        newValue: "archived",
        changeSource: "automated",
        sourceUrl: GEMINI_SOURCE_DEPRECATIONS_URL,
        notes: reason,
      });
      invalidateRouteCache();
      return true;
    });
  }

  /** Withhold a Gemini route when current published pricing no longer supports a free-tier claim. */
  markGeminiNotFree(
    availabilityId: string,
    reason: string,
    sourceId: string,
    claimObservations: ClaimEvidenceObservation[],
    sourceUrl = GEMINI_SOURCE_PRICING_URL,
    linkedSourceIds: string[] = [],
  ): boolean {
    return withTransaction(() => {
      const db = getDb();
      const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
      if (!existing || existing.is_active !== 1 || existing.provider_id !== GEMINI_PROVIDER_ID) return false;
      db.prepare(
        `UPDATE availability
            SET is_active=0, status='unknown',
                verification_confidence=CASE
                  WHEN data_origin='production' THEN verification_confidence
                  ELSE 'unverified'
                END,
                verification_notes=?
          WHERE id=?`,
      ).run(reason, availabilityId);
      this.recordChange({
        entityType: "availability",
        entityId: availabilityId,
        fieldChanged: "free_route_withheld",
        oldValue: `${existing.verification_confidence}/${existing.status}`,
        newValue: "unknown",
        changeSource: "automated",
        sourceUrl,
        notes: reason,
      });
      this.appendVerificationHistory({
        availabilityId,
        modelId: rowNullableText(existing.model_id),
        providerId: rowNullableText(existing.provider_id),
        verifiedBy: `collector:${existing.provider_id}`,
        previousConf: rowNullableText(existing.verification_confidence),
        previousStatus: rowNullableText(existing.status),
        newConf: existing.data_origin === "production"
          ? rowNullableText(existing.verification_confidence)
          : "unverified",
        newStatus: "unknown",
        notes: reason,
      });
      this.linkSources(availabilityId, linkedSourceIds);
      this.recordClaims(availabilityId, claimObservations, sourceId);
      invalidateRouteCache();
      return true;
    });
  }

  /** Ensure every configured Gemini exact-ID route can carry current evidence, even when withheld. */
  ensureGeminiEvidenceRoute(
    modelId: string,
    sourceId: string,
    claimObservations: ClaimEvidenceObservation[],
    reason: string,
    linkedSourceIds: string[] = [],
  ): string {
    return withTransaction(() => {
      const db = getDb();
      const availabilityId = `${modelId}__${GEMINI_PROVIDER_ID}`;
      const existing = db.prepare("SELECT id FROM availability WHERE id = ?").get(availabilityId);
      if (!existing) {
        db.prepare(
          `INSERT INTO availability
            (id, model_id, provider_id, access_type, requires_api_key,
             requires_payment_method, payment_requirement_known, requires_signup,
             status, is_active, source_url, source_title, source_type,
             last_verified_at, verification_method, verification_confidence,
             verification_notes, data_origin, collection_mode)
           VALUES (?, ?, ?, 'direct_api', 1, 0, 0, 1, 'unknown', 0, ?, ?, 'official_docs',
                   ?, 'collector', 'unverified', ?, 'live_collector', 'live')`,
        ).run(
          availabilityId,
          modelId,
          GEMINI_PROVIDER_ID,
          GEMINI_SOURCE_PRICING_URL,
          "Google Gemini API — Pricing",
          this.today,
          reason,
        );
        this.recordChange({
          entityType: "availability",
          entityId: availabilityId,
          fieldChanged: "free_route_withheld",
          oldValue: null,
          newValue: "unknown",
          changeSource: "automated",
          sourceUrl: GEMINI_SOURCE_PRICING_URL,
          notes: reason,
        });
        this.appendVerificationHistory({
          availabilityId,
          modelId,
          providerId: GEMINI_PROVIDER_ID,
          verifiedBy: `collector:${GEMINI_PROVIDER_ID}`,
          newConf: "unverified",
          newStatus: "unknown",
          notes: reason,
        });
      }
      this.linkSources(availabilityId, linkedSourceIds);
      this.recordClaims(availabilityId, claimObservations, sourceId);
      invalidateRouteCache();
      return availabilityId;
    });
  }

  /** Withhold a Groq route after a complete catalog and Free Plan refresh. */
  markGroqNotFree(
    availabilityId: string,
    reason: string,
    sourceId: string,
    claimObservations: ClaimEvidenceObservation[],
    sourceUrl = GROQ_SOURCE_RATELIMITS_URL,
  ): boolean {
    return withTransaction(() => {
      const db = getDb();
      const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
      if (
        !existing ||
        existing.is_active !== 1 ||
        existing.provider_id !== GROQ_PROVIDER_ID
      ) {
        return false;
      }
      db.prepare(
        `UPDATE availability
            SET is_active=0, status='unknown',
                verification_confidence=CASE
                  WHEN data_origin='production' THEN verification_confidence
                  ELSE 'unverified'
                END,
                verification_notes=?
          WHERE id=?`,
      ).run(reason, availabilityId);
      this.recordChange({
        entityType: "availability",
        entityId: availabilityId,
        fieldChanged: "free_route_withheld",
        oldValue: `${existing.verification_confidence}/${existing.status}`,
        newValue: "unknown",
        changeSource: "automated",
        sourceUrl,
        notes: reason,
      });
      this.linkSources(
        availabilityId,
        claimObservations.map((observation) => observation.sourceId ?? sourceId),
      );
      this.recordClaims(availabilityId, claimObservations, sourceId);
      invalidateRouteCache();
      return true;
    });
  }

  /**
   * Remove a provider route from the public free set without claiming it is
   * unavailable. Used only after a complete successful OpenRouter catalog read.
   */
  markOpenRouterNotFree(
    availabilityId: string,
    reason: string,
    sourceId: string,
    claimObservations: ClaimEvidenceObservation[],
  ): boolean {
    return withTransaction(() => {
      const db = getDb();
      const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
      if (!existing || existing.is_active !== 1) return false;
      db.prepare(
        `UPDATE availability
            SET is_active=0, status='unknown',
                verification_confidence=CASE
                  WHEN data_origin='production' THEN verification_confidence
                  ELSE 'unverified'
                END,
                verification_notes=?
          WHERE id=?`,
      ).run(reason, availabilityId);
      this.recordChange({
        entityType: "availability",
        entityId: availabilityId,
        fieldChanged: "free_route_withheld",
        oldValue: `${existing.verification_confidence}/${existing.status}`,
        newValue: "unverified/unknown",
        changeSource: "automated",
        sourceUrl: OPENROUTER_SOURCE_URL,
        notes: reason,
      });
      this.recordClaims(availabilityId, claimObservations, sourceId);
      invalidateRouteCache();
      return true;
    });
  }

  /** Record a complete-catalog negative listing, without inferring inference failure. */
  markOpenRouterUnlisted(
    availabilityId: string,
    reason: string,
    sourceId: string,
    claimObservation: ClaimEvidenceObservation,
  ): boolean {
    return withTransaction(() => {
      const db = getDb();
      const existing = db.prepare("SELECT * FROM availability WHERE id = ?").get(availabilityId);
      if (!existing || existing.is_active !== 1) return false;
      db.prepare(
        `UPDATE availability
            SET is_active=0, status='unknown',
                verification_confidence=CASE
                  WHEN data_origin='production' THEN verification_confidence
                  ELSE 'unverified'
                END,
                verification_notes=?
          WHERE id=?`,
      ).run(reason, availabilityId);
      this.recordChange({
        entityType: "availability",
        entityId: availabilityId,
        fieldChanged: "catalog_unlisted",
        oldValue: `${existing.verification_confidence}/${existing.status}`,
        newValue: "unverified/unknown",
        changeSource: "automated",
        sourceUrl: OPENROUTER_SOURCE_URL,
        notes: reason,
      });
      this.recordClaims(availabilityId, [claimObservation], sourceId);
      invalidateRouteCache();
      return true;
    });
  }

  recordRun(run: {
    id: string;
    collector: string;
    startedAt: string;
    finishedAt: string;
    status: string;
    dryRun: boolean;
    modelsDiscovered: number;
    freeModels: number;
    modelsAdded: number;
    modelsChanged: number;
    modelsRemoved: number;
    freeRoutesAdded: number;
    freeRoutesRemoved: number;
    errorCount: number;
    warningCount: number;
    errorMessage: string | null;
    summary: string;
  }): void {
    const db = getDb();
    db.prepare(
      `INSERT INTO collector_runs
        (id, collector, started_at, finished_at, status, dry_run, models_discovered, free_models,
         models_added, models_changed, models_removed, free_routes_added, free_routes_removed,
         error_count, warning_count, error_message, summary)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      run.id, run.collector, run.startedAt, run.finishedAt, run.status, run.dryRun ? 1 : 0, run.modelsDiscovered,
      run.freeModels, run.modelsAdded, run.modelsChanged, run.modelsRemoved, run.freeRoutesAdded,
      run.freeRoutesRemoved, run.errorCount, run.warningCount, run.errorMessage, run.summary
    );
  }

  async upsertModel(m: import("./types").NormalizedModel): Promise<void> {
    this.upsertModelRow({
      id: m.id,
      name: m.name,
      providerId: m.providerId,
      author: m.providerId,
      family: m.family ?? null,
      version: m.version ?? null,
      releaseDate: null,
      contextWindow: null,
      maxOutputTokens: null,
      inputModalities: [],
      outputModalities: [],
      visionSupport: false,
      toolCalling: false,
      structuredOutput: false,
      reasoningSupport: false,
      isOpenSource: false,
      description: null,
      officialPageUrl: null,
    });
  }

  async upsertAvailability(a: NormalizedAvailability, _issues: string[]): Promise<void> {
    const sourceId = this.ensureSource();
    this.upsertAvailabilityRow(
      {
        id: a.id,
        modelId: a.modelId,
        providerId: a.providerId,
        accessType: a.accessType,
        status: a.status,
        confidence: a.confidence,
         isFree: a.freeAccess ?? false,
         pricingClass: "zero_cost_inference",
         free: { isFree: a.freeAccess ?? false, pricingClass: "zero_cost_inference", accessType: a.accessType, reason: "imported" },
         freeQuotaValue: a.freeQuotaValue ?? null,
         freeQuotaUnit: a.freeQuotaUnit ?? null,
         freeQuotaPeriod: a.freeQuotaPeriod ?? null,
         inputPricePerMillion: a.pricePerMillionIn ?? null,
        outputPricePerMillion: a.pricePerMillionOut ?? null,
        requiresApiKey: a.requiresApiKey ?? true,
        requiresPaymentMethod: a.requiresPaymentMethod ?? false,
        requiresSignup: a.requiresSignup ?? true,
        expiresAt: a.expiresAt ?? null,
        sourceUrl: a.sourceUrl ?? null,
        sourceType: a.sourceType ?? "official_docs",
        sourceTitle: a.sourceTitle ?? "OpenRouter",
        apiFormat: "openai_chat_completions",
      } as NormalizedAvailabilityRow,
      sourceId
    );
  }

  async finish(_result: CollectorResult): Promise<void> {
    // Run-level record is written by runOpenRouterCollector.
  }
}
