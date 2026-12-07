import type {
  AccessType,
  AvailabilityStatus,
  ClaimEvidenceObservation,
  VerificationConfidence,
  CollectionMode,
} from "../types";
import {
  fetchJsonWithRetry,
  CollectorHttpError,
  type FetchLike,
  type FetchOptions,
  type FreeClassification,
  type NormalizedModel,
  type NormalizedModelRow,
  type NormalizedAvailabilityRow,
} from "./openrouter";
import type { Collector, RawModelListing, RawPricing, NormalizedAvailability } from "./types";
import {
  GEMINI_CLAIM_TTL_MS,
  type GeminiOfficialEvidence,
  type GeminiPricingEvidence,
} from "./gemini-evidence";

// ---------------------------------------------------------------------------
// Official Google Gemini / Google AI Studio API — source of truth.
//
// Model catalog:
//   - Public docs:  https://ai.google.dev/gemini-api/docs/models
//   - Live API:     GET https://generativelanguage.googleapis.com/v1beta/models
//                   (REQUIRES ?key=API_KEY — verified: 403 without a key)
//
// Published pricing:
//   https://ai.google.dev/gemini-api/docs/pricing
//   Current route claims are parsed from the official pricing page at refresh
//   time. Replacement rates are only applied to a legacy ID when Google's
//   deprecation page explicitly says requests route to that model at its rates.
//
// Rate limits:
//   https://ai.google.dev/gemini-api/docs/rate-limits
//   IMPORTANT: Google no longer publishes a fixed public RPM/RPD/TPM grid for
//   the standard Gemini API. The official docs state limits vary by usage tier
//   and are shown per-project in Google AI Studio. The per-model token-rate
//   figures on that page ARE the published "tokens per minute" limit, captured
//   here as rate_limit_tpm. Per-minute request (RPM) and daily request (RPD)
//   limits are dynamic/unknown and stored as NULL (do NOT invent them).
//
// Billing:
//   https://ai.google.dev/gemini-api/docs/billing
//   The Free tier requires no credit card / no payment method.
// ---------------------------------------------------------------------------

export const GEMINI_PROVIDER_ID = "google";
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_MODELS_URL = `${GEMINI_API_BASE}/models`;

export const GEMINI_SOURCE_CATALOG_ID = "src-gemini-models-api";
export const GEMINI_SOURCE_CATALOG_URL = "https://aistudio.google.com/docs/models";
export const GEMINI_SOURCE_CATALOG_API_ID = "src-gemini-catalog-api";
export const GEMINI_SOURCE_CATALOG_API_URL = GEMINI_MODELS_URL;
export const GEMINI_SOURCE_PRICING_ID = "src-gemini-pricing";
export const GEMINI_SOURCE_PRICING_URL = "https://aistudio.google.com/docs/pricing";
export const GEMINI_SOURCE_DEPRECATIONS_ID = "src-gemini-deprecations";
export const GEMINI_SOURCE_DEPRECATIONS_URL = "https://aistudio.google.com/docs/deprecations";
export const GEMINI_SOURCE_RATELIMITS_ID = "src-gemini-rate-limits";
export const GEMINI_SOURCE_RATELIMITS_URL = "https://ai.google.dev/gemini-api/docs/rate-limits";
export const GEMINI_SOURCE_BILLING_ID = "src-gemini-billing";
export const GEMINI_SOURCE_BILLING_URL = "https://ai.google.dev/gemini-api/docs/billing";
export const GEMINI_MODELS_MARKDOWN_URL = "https://aistudio.google.com/docs/models.md";
export const GEMINI_PRICING_MARKDOWN_URL = "https://aistudio.google.com/docs/pricing.md";
export const GEMINI_DEPRECATIONS_MARKDOWN_URL = "https://aistudio.google.com/docs/deprecations.md";

export interface GeminiSourceIds {
  catalog: string;
  catalogApi: string;
  pricing: string;
  deprecations: string;
  rateLimits: string;
  billing: string;
}

export const GEMINI_SOURCE_IDS: GeminiSourceIds = {
  catalog: GEMINI_SOURCE_CATALOG_ID,
  catalogApi: GEMINI_SOURCE_CATALOG_API_ID,
  pricing: GEMINI_SOURCE_PRICING_ID,
  deprecations: GEMINI_SOURCE_DEPRECATIONS_ID,
  rateLimits: GEMINI_SOURCE_RATELIMITS_ID,
  billing: GEMINI_SOURCE_BILLING_ID,
};

export interface GeminiModel {
  name: string; // e.g. "models/gemini-2.5-flash"
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  version?: string;
  baseModelId?: string;
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTemperature?: number;
}

export interface GeminiCatalogResponse {
  models?: GeminiModel[];
}

export interface GeminiOfficialDocuments {
  modelsMarkdown: string | null;
  pricingMarkdown: string | null;
  deprecationsMarkdown: string | null;
  sourceErrors: string[];
}

interface GeminiFreeTierEntry {
  free: boolean;
  inputPrice: number; // USD per million tokens (0 = free)
  outputPrice: number; // USD per million tokens (0 = free)
  /** Published per-model token-rate limit (TPM) from the official rate-limits docs. */
  tpm: number | null;
  confidence: VerificationConfidence;
  notes?: string;
}

/**
 * Transcription of Google's official pricing + rate-limits pages (2026-08-13).
 * A model is FREE only when the official pricing page lists it as "Free of
 * charge". TPM values are the published per-model token-rate limits. RPM/RPD
 * are intentionally NOT recorded here (Google states they are dynamic per
 * usage tier and not a fixed public grid).
 *
 * Models NOT present in this table are treated as unknown and are not imported
 * by the collector.
 */
export const GEMINI_FREE_TIER: Record<string, GeminiFreeTierEntry> = {
  "gemini-2.5-flash": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely", notes: "Deprecated API alias; live collection must confirm its documented replacement-rate rule." },
  "gemini-2.5-flash-lite": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely", notes: "Prior Gemini 2.5 model usage is required; project-specific eligibility is not inferred." },
  "gemini-2.5-flash-lite-preview": { free: true, inputPrice: 0, outputPrice: 0, tpm: 10_000_000, confidence: "likely" },
  "gemini-2.5-pro": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely", notes: "Deprecated API alias; live collection must confirm its documented replacement-rate rule." },
  "gemini-2.0-flash": { free: true, inputPrice: 0, outputPrice: 0, tpm: 10_000_000, confidence: "likely" },
  "gemini-2.0-flash-lite": { free: true, inputPrice: 0, outputPrice: 0, tpm: 10_000_000, confidence: "likely" },
  "gemini-3-flash": { free: true, inputPrice: 0, outputPrice: 0, tpm: 3_000_000, confidence: "likely" },
  "gemini-3.6-flash": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely" },
  "gemini-3.1-flash-lite": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely", notes: "Current route with a documented future shutdown date; per-project quotas are not inferred." },
  "gemini-3.5-flash-lite": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely" },
  "gemma-4": { free: true, inputPrice: 0, outputPrice: 0, tpm: null, confidence: "likely" },
  "gemini-embedding": { free: true, inputPrice: 0, outputPrice: 0, tpm: 500_000, confidence: "likely" },
  "gemini-embedding-2": { free: true, inputPrice: 0, outputPrice: 0, tpm: 500_000, confidence: "likely" },
  // Explicitly paid-only: present so the collector can correctly mark it PAID
  // (and so a free→paid / paid→free transition is observable in tests).
  "gemini-3.1-pro-preview": { free: false, inputPrice: 1.5, outputPrice: 6, tpm: 1_000_000, confidence: "likely", notes: "Paid-only preview on the Gemini API." },
};

/**
 * Bundled, frozen snapshot of the official Gemini model catalog. Available for
 * read-only dry runs without an API key (the live models.list endpoint requires
 * a key); normal collection refuses to persist it as current availability.
 */
export const GEMINI_CATALOG_SNAPSHOT: GeminiModel[] = [
  { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", description: "Fast multimodal model with a free tier.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.5" },
  { name: "models/gemini-2.5-flash-lite", displayName: "Gemini 2.5 Flash-Lite", description: "Cost-efficient multimodal model.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.5" },
  { name: "models/gemini-2.5-flash-lite-preview", displayName: "Gemini 2.5 Flash-Lite Preview", description: "Preview of Flash-Lite.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.5" },
  { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", description: "High-capability multimodal model.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.5" },
  { name: "models/gemini-2.0-flash", displayName: "Gemini 2.0 Flash", description: "Fast multimodal model.", inputTokenLimit: 1048576, outputTokenLimit: 8192, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.0" },
  { name: "models/gemini-2.0-flash-lite", displayName: "Gemini 2.0 Flash-Lite", description: "Small efficient model.", inputTokenLimit: 1048576, outputTokenLimit: 8192, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "2.0" },
  { name: "models/gemini-3-flash", displayName: "Gemini 3 Flash", description: "Next-gen fast model.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "3.0" },
  { name: "models/gemini-3.1-pro-preview", displayName: "Gemini 3.1 Pro Preview", description: "Paid-only preview model.", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "3.1" },
  { name: "models/gemma-4", displayName: "Gemma 4", description: "Open model family.", inputTokenLimit: 262144, outputTokenLimit: 8192, supportedGenerationMethods: ["generateContent", "streamGenerateContent", "countTokens"], version: "4" },
  { name: "models/gemini-embedding-2", displayName: "Gemini Embedding 2", description: "Embedding model.", inputTokenLimit: 8192, outputTokenLimit: 0, supportedGenerationMethods: ["embedContent"], version: "2" },
];

// ---------------------------------------------------------------------------
// Parsing / validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCatalogModel(value: unknown): GeminiModel {
  if (!isRecord(value)) return { name: "" };
  const methods = value.supportedGenerationMethods;
  const supportedGenerationMethods: string[] | undefined = Array.isArray(methods)
    ? (methods as unknown[]).filter((method): method is string => typeof method === "string")
    : undefined;
  return {
    name: typeof value.name === "string" ? value.name : "",
    displayName: typeof value.displayName === "string" ? value.displayName : undefined,
    description: typeof value.description === "string" ? value.description : undefined,
    inputTokenLimit: typeof value.inputTokenLimit === "number" ? value.inputTokenLimit : undefined,
    outputTokenLimit: typeof value.outputTokenLimit === "number" ? value.outputTokenLimit : undefined,
    supportedGenerationMethods,
    version: typeof value.version === "string" ? value.version : undefined,
    baseModelId: typeof value.baseModelId === "string" ? value.baseModelId : undefined,
    temperature: typeof value.temperature === "number" ? value.temperature : undefined,
    topP: typeof value.topP === "number" ? value.topP : undefined,
    topK: typeof value.topK === "number" ? value.topK : undefined,
    maxTemperature: typeof value.maxTemperature === "number" ? value.maxTemperature : undefined,
  };
}

export function parseCatalog(json: unknown): GeminiModel[] {
  const models = isRecord(json) ? json.models : undefined;
  if (!Array.isArray(models)) {
    throw new CollectorHttpError("Malformed catalog: missing `models` array");
  }
  const entries: unknown[] = models;
  return entries.map(parseCatalogModel);
}

async function fetchMarkdownWithRetry(url: string, opts: FetchOptions = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRetries = opts.maxRetries ?? 3;
  const baseRetryMs = opts.baseRetryMs ?? 400;
  const doFetch: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    try {
      const response = await doFetch(url, {
        method: "GET",
        headers: {
          Accept: "text/markdown, text/plain;q=0.9, */*;q=0.1",
          "User-Agent": "freeai.today-collector/1.0 (+https://freeai.today)",
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.status === 429 || response.status >= 500) {
        lastError = new CollectorHttpError(`Official docs HTTP ${response.status}`, response.status);
      } else if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new CollectorHttpError(`Official docs HTTP ${response.status}: ${body.slice(0, 200)}`, response.status);
      } else {
        const markdown = await response.text();
        if (markdown.trim().length < 200) {
          throw new CollectorHttpError("Official docs response was empty or unexpectedly short.");
        }
        return markdown;
      }
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
    }

    if (attempt < maxRetries) {
      const delayMs = baseRetryMs * Math.pow(2, attempt);
      await new Promise<void>((resolve, reject) => {
        const delayTimer = setTimeout(resolve, delayMs);
        opts.signal?.addEventListener("abort", () => {
          clearTimeout(delayTimer);
          reject(new CollectorHttpError("Request aborted", undefined, "abort"));
        }, { once: true });
      });
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new CollectorHttpError("Official docs request failed", undefined, lastError);
}

function externalIdOf(name: string): string {
  return name.replace(/^models\//, "");
}

function deriveModalities(raw: GeminiModel, id: string): {
  inputModalities: string[];
  outputModalities: string[];
  visionSupport: boolean;
  toolCalling: boolean;
  reasoningSupport: boolean;
  isOpenSource: boolean;
} {
  const methods = raw.supportedGenerationMethods ?? [];
  const lower = id.toLowerCase();

  if (methods.includes("embedContent") || lower.includes("embedding")) {
    return {
      inputModalities: ["text"],
      outputModalities: ["text"],
      visionSupport: false,
      toolCalling: false,
      reasoningSupport: false,
      isOpenSource: lower.startsWith("gemma"),
    };
  }

  if (lower.includes("image") || lower.includes("imagen") || lower.includes("nano-banana")) {
    return {
      inputModalities: ["text", "image"],
      outputModalities: ["image"],
      visionSupport: true,
      toolCalling: false,
      reasoningSupport: false,
      isOpenSource: false,
    };
  }

  // General Gemini chat models accept multimodal input (text + image + audio).
  const reasoning = /\b(2\.5|3\.)|flash|pro/.test(lower) && !lower.includes("2.0-flash-lite");
  return {
    inputModalities: ["text", "image", "audio"],
    outputModalities: ["text"],
    visionSupport: true,
    toolCalling: true,
    reasoningSupport: reasoning,
    isOpenSource: lower.startsWith("gemma"),
  };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

export function normalizeModel(
  raw: GeminiModel,
  providerId: string = GEMINI_PROVIDER_ID,
  collectionMode: CollectionMode = "frozen",
  publishedPricing?: GeminiPricingEvidence,
): NormalizedModel<GeminiModel> {
  const externalId = externalIdOf(raw.name);
  const modelId = externalId; // unprefixed — matches seed google model ids
  const availId = `${modelId}__${providerId}`;

  const entry = GEMINI_FREE_TIER[externalId];
  const isFree = publishedPricing
    ? publishedPricing.status === "free"
    : !!entry?.free;
  const inputPrice = publishedPricing
    ? (publishedPricing.status === "free" ? 0 : null)
    : entry?.inputPrice ?? null;
  const outputPrice = publishedPricing
    ? (publishedPricing.status === "free" ? 0 : null)
    : entry?.outputPrice ?? null;
  const tpm = publishedPricing ? null : entry?.tpm ?? null;

  let free: FreeClassification;
  if (publishedPricing?.status === "unknown") {
    free = {
      isFree: false,
      pricingClass: "unknown",
      accessType: "direct_api",
      reason: "The current official pricing page did not establish Free tier pricing for this exact ID.",
    };
  } else if (publishedPricing?.status === "paid") {
    free = {
      isFree: false,
      pricingClass: "paid",
      accessType: "direct_api",
      reason: "The current official pricing page does not list free-of-charge input and output for this exact ID.",
    };
  } else if (publishedPricing?.status === "free") {
    const pricingBasis = publishedPricing.basis === "documented_alias"
      ? `Google explicitly routes this ID to ${publishedPricing.pricingModelId ?? "a replacement"} at replacement rates.`
      : "Google's pricing page lists this exact model ID.";
    free = {
      isFree: true,
      pricingClass: "free_tier",
      accessType: "direct_api",
      reason:
        `Published Google Free tier pricing: input and output are free of charge. ${pricingBasis} ` +
        "This does not establish the configured project's eligibility, billing state, quotas, or inference success.",
    };
  } else if (!entry) {
    free = {
      isFree: false,
      pricingClass: "unknown",
      accessType: "direct_api",
      reason: "Not present in the official Gemini free-tier / pricing transcription — cannot assert free status.",
    };
  } else if (!entry.free) {
    free = {
      isFree: false,
      pricingClass: "paid",
      accessType: "direct_api",
      reason: `Paid-only on the Gemini API (input $${entry.inputPrice}/M, output $${entry.outputPrice}/M). ${entry.notes ?? ""}`.trim(),
    };
  } else {
    const tpmNote = tpm != null
      ? `Per-model token-rate limit: ${tpm.toLocaleString()} TPM (from Google's official rate-limits docs).`
      : "Per-model token-rate limit not published as a fixed value.";
    free = {
      isFree: true,
      pricingClass: "free_tier",
      accessType: "direct_api",
      reason:
        "Free tier via Google AI Studio / Gemini API (direct provider access, NOT an aggregator). " +
        "Input and output tokens are free of charge on the Free tier. " +
        "Per-minute request (RPM) and daily request (RPD) limits vary by usage tier and are shown per-project in Google AI Studio; " +
        "Google's official docs do not publish a fixed public RPM/RPD grid for the standard API. " +
        `${tpmNote} No credit card required for the Free tier.`,
    };
  }

  const mod = deriveModalities(raw, externalId);
  const family = externalId.replace(/-(\d+(\.\d+)*).*$/, "") || externalId;

  const model: NormalizedModelRow = {
    id: modelId,
    name: raw.displayName ?? externalId,
    providerId: GEMINI_PROVIDER_ID,
    author: GEMINI_PROVIDER_ID,
    family,
    version: raw.version ?? (externalId.match(/(\d+(?:\.\d+)*)/) ?? [null])[1],
    releaseDate: null,
    contextWindow: raw.inputTokenLimit ?? null,
    maxOutputTokens: raw.outputTokenLimit ?? null,
    inputModalities: mod.inputModalities,
    outputModalities: mod.outputModalities,
    visionSupport: mod.visionSupport,
    toolCalling: mod.toolCalling,
    structuredOutput: true,
    reasoningSupport: mod.reasoningSupport,
    isOpenSource: mod.isOpenSource,
    description: raw.description ?? null,
    officialPageUrl: `https://ai.google.dev/gemini-api/docs/models#${externalId.replace(/\./g, "-")}`,
  };

  let availability: NormalizedAvailabilityRow | null = null;
  if (isFree && (entry || publishedPricing?.status === "free")) {
    availability = {
      id: availId,
      modelId,
      providerId: GEMINI_PROVIDER_ID,
      accessType: "direct_api" as AccessType,
      status: "available",
      confidence: entry?.confidence ?? "likely",
      isFree: true,
      pricingClass: "free_tier",
      free,
      inputPricePerMillion: inputPrice,
      outputPricePerMillion: outputPrice,
      rateLimitRpm: null,
      rateLimitTpm: tpm,
      dailyLimit: null,
      monthlyLimit: null,
       requiresApiKey: true,
       requiresPaymentMethod: false,
       paymentRequirementKnown: true,
       requiresSignup: true,
       expiresAt: null,
      sourceUrl: GEMINI_SOURCE_PRICING_URL,
      sourceType: "official_docs",
      sourceTitle: "Google AI Studio / Gemini API",
      apiFormat: "gemini",
      collectionMode,
    };
  }

  return { model, availability, isFree, free, raw };
}

// ---------------------------------------------------------------------------
// Collector (implements the shared Collector contract)
// ---------------------------------------------------------------------------

export class GeminiCollector {
  readonly id = GEMINI_PROVIDER_ID;
  readonly displayName = "Google Gemini / AI Studio";

  /** Fetch + parse the live catalog. Throws (without side effects) on failure. */
  async fetchCatalog(opts: FetchOptions & { apiKey?: string } = {}): Promise<GeminiModel[]> {
    const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
    const url = apiKey ? `${GEMINI_MODELS_URL}?key=${encodeURIComponent(apiKey)}` : GEMINI_MODELS_URL;
    const json = await fetchJsonWithRetry(url, opts);
    return parseCatalog(json);
  }

  async fetchOfficialDocuments(opts: FetchOptions = {}): Promise<GeminiOfficialDocuments> {
    const sources = [
      ["models", GEMINI_MODELS_MARKDOWN_URL],
      ["pricing", GEMINI_PRICING_MARKDOWN_URL],
      ["deprecations", GEMINI_DEPRECATIONS_MARKDOWN_URL],
    ] as const;
    const results = await Promise.allSettled(
      sources.map(([, url]) => fetchMarkdownWithRetry(url, opts)),
    );
    const markdownBySource = new Map<string, string | null>();
    const sourceErrors: string[] = [];
    results.forEach((result, index) => {
      const [source] = sources[index];
      if (result.status === "fulfilled") {
        markdownBySource.set(source, result.value);
      } else {
        markdownBySource.set(source, null);
        sourceErrors.push(
          `${source}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        );
      }
    });
    return {
      modelsMarkdown: markdownBySource.get("models") ?? null,
      pricingMarkdown: markdownBySource.get("pricing") ?? null,
      deprecationsMarkdown: markdownBySource.get("deprecations") ?? null,
      sourceErrors,
    };
  }

  getClaimEvidence(
    exactModelId: string,
    apiCatalogIds: ReadonlySet<string>,
    evidence: GeminiOfficialEvidence,
    sourceIds: GeminiSourceIds = GEMINI_SOURCE_IDS,
  ): ClaimEvidenceObservation[] {
    const lifecycleSourceIsDeprecations =
      evidence.lifecycle.status === "deprecated_alias" ||
      evidence.lifecycle.status === "scheduled_shutdown" ||
      evidence.lifecycle.status === "shutdown";
    const observations: ClaimEvidenceObservation[] = [];
    if (evidence.evaluatedClaims.catalogListing) {
      observations.push({
        claimKey: "catalog_listing",
        value: {
          exactModelId,
          listed: apiCatalogIds.has(exactModelId),
          scope: "Exact ID in the models.list API response; catalog observation only.",
          publicDocsMentioned: evidence.publicDocsMentioned,
        },
        freshnessTtlMs: GEMINI_CLAIM_TTL_MS,
        sourceId: sourceIds.catalogApi,
        sourceUrl: GEMINI_SOURCE_CATALOG_API_URL,
        sourceTitle: "Google Gemini API — models.list",
        confidence: "verified" as const,
      });
    }
    if (evidence.evaluatedClaims.pricing) {
      observations.push({
        claimKey: "pricing",
        value: {
          exactModelId,
          classification: evidence.pricing.status === "free"
            ? evidence.pricing.basis === "documented_alias" ? "free_tier_via_redirect" : "free_tier"
            : evidence.pricing.status,
          publishedFreeTier: evidence.pricing.status === "free",
          pricingBasis: evidence.pricing.basis,
          pricingModelId: evidence.pricing.pricingModelId,
          input: evidence.pricing.input,
          output: evidence.pricing.output,
        },
        freshnessTtlMs: GEMINI_CLAIM_TTL_MS,
        sourceId: sourceIds.pricing,
        sourceUrl: GEMINI_SOURCE_PRICING_URL,
        sourceTitle: "Google Gemini API — Pricing",
        confidence: "verified" as const,
      });
    }
    if (evidence.evaluatedClaims.lifecycle) {
      observations.push({
        claimKey: "lifecycle",
        value: {
          exactModelId,
          ...evidence.lifecycle,
        },
        freshnessTtlMs: GEMINI_CLAIM_TTL_MS,
        sourceId: lifecycleSourceIsDeprecations ? sourceIds.deprecations : sourceIds.catalog,
        sourceUrl: lifecycleSourceIsDeprecations ? GEMINI_SOURCE_DEPRECATIONS_URL : GEMINI_SOURCE_CATALOG_URL,
        sourceTitle: lifecycleSourceIsDeprecations
          ? "Google Gemini API — Deprecations"
          : "Google Gemini API — Models",
        confidence: "verified" as const,
      });
    }
    return observations;
  }

  // --- Generic Collector contract (used by the example orchestrator/registry) ---

  async discover(): Promise<RawModelListing[]> {
    return GEMINI_CATALOG_SNAPSHOT.map((m) => ({
      externalId: externalIdOf(m.name),
      displayName: m.displayName ?? m.name,
      family: m.name.replace(/-(\d+(\.\d+)*).*$/, "") || m.name,
      version: m.version,
    }));
  }

  async fetchPricing(externalId: string): Promise<RawPricing | null> {
    const entry = GEMINI_FREE_TIER[externalId];
    if (!entry) return null;
    return {
      externalId,
      freeAccess: entry.free,
      accessType: "direct_api",
      status: "available",
      requiresPaymentMethod: false,
      requiresApiKey: true,
      requiresSignup: true,
      pricePerMillionIn: entry.inputPrice,
      pricePerMillionOut: entry.outputPrice,
      sourceUrl: GEMINI_SOURCE_PRICING_URL,
      sourceTitle: "Google AI Studio / Gemini API",
      sourceType: "official_docs",
      expiresAt: null,
    };
  }

  normalize(externalId: string, raw: RawPricing): NormalizedAvailability {
    const entry = GEMINI_FREE_TIER[externalId];
    const tpm = entry?.tpm ?? null;
    return {
      id: `${externalId}__${GEMINI_PROVIDER_ID}`,
      modelId: externalId,
      providerId: GEMINI_PROVIDER_ID,
      externalId,
      freeAccess: !!raw.freeAccess,
      accessType: raw.accessType ?? "direct_api",
      status: raw.status ?? "available",
      confidence: entry?.confidence ?? "likely",
      requiresPaymentMethod: raw.requiresPaymentMethod ?? false,
      paymentRequirementKnown: true,
      requiresApiKey: raw.requiresApiKey ?? true,
      requiresSignup: raw.requiresSignup ?? true,
      pricePerMillionIn: raw.pricePerMillionIn ?? null,
      pricePerMillionOut: raw.pricePerMillionOut ?? null,
      freeQuotaValue: null,
      freeQuotaUnit: null,
      freeQuotaPeriod: null,
      expiresAt: raw.expiresAt ?? null,
      sourceUrl: raw.sourceUrl ?? null,
      sourceTitle: raw.sourceTitle ?? null,
      sourceType: raw.sourceType ?? "official_docs",
    };
  }

  validate(_a: NormalizedAvailability): string[] {
    return [];
  }
}

export const geminiCollector = new GeminiCollector() as unknown as Collector;
