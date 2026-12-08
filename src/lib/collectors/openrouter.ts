import type {
  AccessType,
  AvailabilityStatus,
  VerificationConfidence,
  CollectionMode,
  ClaimEvidenceObservation,
} from "../types";

// ---------------------------------------------------------------------------
// Official OpenRouter API — single source of truth for this collector.
//
// Endpoint: GET https://openrouter.ai/api/v1/models
// Docs:     https://openrouter.ai/docs/api/api-reference/models/get-models
//
// Auth: NOT required for the public model-list endpoint (verified against the
//       official docs; an API key is only needed to make inference requests).
// Rate limits: the public catalog is served by OpenRouter's CDN; we still
//               apply our own client-side timeout + retry/backoff so we never
//               hammer the endpoint.
//
// Each model in `data` exposes:
//   id                 stable slug, e.g. "meta-llama/llama-3.1-8b-instruct:free"
//   name               human display name
//   canonical_slug     normalized id (author/slug)
//   context_length     integer token context window
//   created            unix seconds
//   description        free text
//   architecture       { input_modalities[], output_modalities[], modality, instruct_type, tokenizer }
//   pricing            { prompt, completion, request, image, web_search, internal_reasoning,
//                        input_cache_read, input_cache_write, ... } — ALL strings, USD per unit.
//                        A value of "0" means that dimension is free.
//   top_provider       { is_moderated, context_length, max_completion_tokens }
//   per_request_limits { completion_tokens, prompt_tokens } | null
//   supported_parameters[]   e.g. ["tools", "response_format", "temperature"]
//   supported_voices   string[] | null
//   reasoning          { default_enabled, default_effort, ... } | null
//   links.details      relative API path to the per-model endpoints
//   expiration_date    ISO date (YYYY-MM-DD) or null — when the model may be removed
//   knowledge_cutoff   ISO date or null
// ---------------------------------------------------------------------------

export const OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";
export const OPENROUTER_MODELS_URL = `${OPENROUTER_API_BASE}/models`;
export const OPENROUTER_PROVIDER_ID = "openrouter";
export const OPENROUTER_MODELS_PAGE = "https://openrouter.ai/models";

// Canonical source used for every claim this collector imports. Linking every
// free route to this one source (instead of creating 400 near-identical rows)
// keeps sources de-duplicated across runs.
export const OPENROUTER_SOURCE_ID = "src-openrouter-models-api";
export const OPENROUTER_SOURCE_URL = OPENROUTER_MODELS_URL;

export interface OpenRouterPricing {
  prompt?: string;
  completion?: string;
  request?: string;
  audio?: string;
  audio_output?: string;
  image?: string;
  image_output?: string;
  web_search?: string;
  internal_reasoning?: string;
  input_audio_cache?: string;
  input_cache_read?: string;
  input_cache_write?: string;
  input_cache_write_1h?: string;
  image_token?: string;
  discount?: number;
  overrides?: OpenRouterPricingOverride[] | null;
  [key: string]: unknown;
}

export interface OpenRouterPricingOverride {
  prompt?: string;
  completion?: string;
  request?: string;
  audio?: string;
  audio_output?: string;
  image?: string;
  image_output?: string;
  web_search?: string;
  internal_reasoning?: string;
  input_audio_cache?: string;
  input_cache_read?: string;
  input_cache_write?: string;
  input_cache_write_1h?: string;
  image_token?: string;
  min_prompt_tokens?: number;
  utc_start?: number;
  utc_end?: number;
  utc_days?: string[];
  [key: string]: unknown;
}

export interface OpenRouterArchitecture {
  input_modalities?: string[];
  output_modalities?: string[];
  modality?: string;
  instruct_type?: string;
  tokenizer?: string;
}

export interface OpenRouterTopProvider {
  is_moderated?: boolean;
  context_length?: number;
  max_completion_tokens?: number;
}

export interface OpenRouterReasoning {
  default_enabled?: boolean;
  default_effort?: string;
}

export interface OpenRouterModel {
  id: string;
  name: string;
  canonical_slug?: string;
  context_length?: number;
  created?: number;
  description?: string;
  architecture?: OpenRouterArchitecture;
  pricing?: OpenRouterPricing;
  top_provider?: OpenRouterTopProvider;
  per_request_limits?: { completion_tokens?: number; prompt_tokens?: number } | null;
  supported_parameters?: string[];
  supported_voices?: string[] | null;
  reasoning?: OpenRouterReasoning | null;
  links?: { details?: string };
  expiration_date?: string | null;
  knowledge_cutoff?: string | null;
}

export interface OpenRouterCatalogResponse {
  data: OpenRouterModel[];
}

/** Public catalog observations expire after six hours. */
export const OPENROUTER_CLAIM_TTL_MS = 6 * 60 * 60 * 1000;

/** Exact provider-ID evidence for catalog presence and published prices only. */
export function getOpenRouterClaimEvidence(
  raw: OpenRouterModel,
  pricingClass?: FreeClassification["pricingClass"],
): ClaimEvidenceObservation[] {
  return [
    {
      claimKey: "catalog_listing",
      value: { exactModelId: raw.id, listed: true },
      freshnessTtlMs: OPENROUTER_CLAIM_TTL_MS,
    },
    {
      claimKey: "pricing",
      value: {
        exactModelId: raw.id,
        reportedPrices: raw.pricing ?? null,
        classification: pricingClass ?? classifyPricing(raw.pricing).pricingClass,
      },
      freshnessTtlMs: OPENROUTER_CLAIM_TTL_MS,
    },
  ];
}

export function getOpenRouterUnlistedEvidence(modelId: string): ClaimEvidenceObservation[] {
  return [
    {
      claimKey: "catalog_listing",
      value: { exactModelId: modelId, listed: false },
      freshnessTtlMs: OPENROUTER_CLAIM_TTL_MS,
    },
    {
      claimKey: "pricing",
      value: {
        exactModelId: modelId,
        reportedPrices: null,
        classification: "unknown",
        reason: "This exact ID is absent from the current catalog; its current price was not reported.",
      },
      freshnessTtlMs: OPENROUTER_CLAIM_TTL_MS,
    },
  ];
}

// ---------------------------------------------------------------------------
// Pricing helpers
// ---------------------------------------------------------------------------

/** OpenRouter prices are USD *per token*. Convert to USD *per million tokens*. */
export function pricePerMillion(priceStr: string | number | undefined | null): number | null {
  if (priceStr == null) return null;
  const n = typeof priceStr === "number" ? priceStr : Number(priceStr);
  if (!Number.isFinite(n)) return null;
  return n * 1_000_000;
}

/**
 * Decide whether a model is genuinely FREE (zero-cost inference) vs PAID.
 *
 * RULE (documented, authoritative):
 *   A model is classified FREE only when EVERY usage-priced dimension that
 *   OpenRouter exposes is explicitly "0" (zero cost). We deliberately do NOT
 *   trust the model name (e.g. a ":free" suffix is a hint, not proof) and we
 *   do NOT treat promotional credits / free-tier quotas as "free" — those are
 *   separate `AccessType`s and OpenRouter's free models here are pure
 *   zero-cost inference.
 *
 *   Prompt/completion must be present. All reported price dimensions and
 *   conditional overrides are checked; unknown fields and malformed values
 *   produce `unknown`, never a free or paid classification.
 *
 * Returns the classification used for both ingestion and the UI "why free".
 */
export interface FreeClassification {
  isFree: boolean;
  /** Short machine classification used in notes / debugging. */
  pricingClass: "zero_cost_inference" | "free_tier" | "paid" | "unknown";
  accessType: AccessType;
  reason: string;
}

const FREE_PRICE_KEYS = [
  "prompt",
  "completion",
  "request",
  "audio",
  "audio_output",
  "image",
  "image_output",
  "image_token",
  "web_search",
  "internal_reasoning",
  "input_audio_cache",
  "input_cache_read",
  "input_cache_write",
  "input_cache_write_1h",
] as const;
const OVERRIDE_CONDITION_KEYS = new Set(["min_prompt_tokens", "utc_start", "utc_end", "utc_days"]);

export function classifyPricing(pricing: OpenRouterPricing | undefined | null): FreeClassification {
  if (!pricing) {
    return {
      isFree: false,
      pricingClass: "unknown",
      accessType: "free_through_aggregator",
      reason: "No pricing object returned by the API — cannot assert free status.",
    };
  }

  const problems: string[] = [];
  const unknowns: string[] = [];
  let hasPositive = false;
  let hasNegative = false;
  const rawDiscount = pricing.discount;
  const discount =
    rawDiscount === undefined
      ? 0
      : typeof rawDiscount === "number" &&
          Number.isFinite(rawDiscount) &&
          rawDiscount >= 0 &&
          rawDiscount <= 1
        ? rawDiscount
        : null;
  if (discount === null) unknowns.push("discount is not a finite fraction between 0 and 1");

  for (const key of ["prompt", "completion"] as const) {
    if (pricing[key] == null) unknowns.push(`required ${key} price is missing`);
  }

  const inspectPrice = (raw: unknown, key: string, scope: string) => {
    if (raw === undefined) return;
    if (
      raw === null ||
      (typeof raw !== "string" && typeof raw !== "number") ||
      (typeof raw === "string" && raw.trim() === "")
    ) {
      unknowns.push(`${scope}${key} has an unsupported value`);
      return;
    }
    const amount = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(amount)) {
      unknowns.push(`${scope}${key} is not numeric`);
    } else if (amount < 0) {
      hasNegative = true;
      problems.push(`${scope}${key}=${raw} (negative sentinel)`);
    } else if (amount > 0) {
      hasPositive = true;
      problems.push(`${scope}${key}=${raw}`);
    }
  };

  for (const [key, raw] of Object.entries(pricing)) {
    if ((FREE_PRICE_KEYS as readonly string[]).includes(key)) {
      inspectPrice(raw, key, "");
    } else if (key !== "discount" && key !== "overrides") {
      unknowns.push(`unrecognized pricing field '${key}'`);
    }
  }

  const rawOverrides = pricing.overrides;
  if (rawOverrides === null) {
    unknowns.push("conditional overrides are null instead of an array");
  } else if (rawOverrides !== undefined) {
    if (!Array.isArray(rawOverrides)) {
      unknowns.push("conditional overrides are not an array");
    } else {
      rawOverrides.forEach((rawOverride, index) => {
        const scope = `override[${index}].`;
        if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) {
          unknowns.push(`${scope}entry is not an object`);
          return;
        }
        if (!FREE_PRICE_KEYS.some((key) => rawOverride[key] !== undefined)) {
          unknowns.push(`${scope}no price dimensions are reported`);
        }
        for (const [key, raw] of Object.entries(rawOverride)) {
          if (!(FREE_PRICE_KEYS as readonly string[]).includes(key) && !OVERRIDE_CONDITION_KEYS.has(key)) {
            unknowns.push(`unrecognized ${scope}field '${key}'`);
          } else if (
            key === "utc_days" &&
            (!Array.isArray(raw) || !raw.every((day) => typeof day === "string"))
          ) {
            unknowns.push(`${scope}utc_days is not an array of strings`);
          } else if (
            key !== "utc_days" &&
            OVERRIDE_CONDITION_KEYS.has(key) &&
            (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0)
          ) {
            unknowns.push(`${scope}${key} is not a non-negative finite number`);
          }
        }
        for (const key of FREE_PRICE_KEYS) inspectPrice(rawOverride[key], key, scope);
      });
    }
  }

  if (hasNegative || unknowns.length > 0) {
    return {
      isFree: false,
      pricingClass: "unknown",
      accessType: "free_through_aggregator",
      reason: [
        "Cannot assert zero-cost inference",
        problems.length ? `negative/sentinel price(s): ${problems.join(", ")}` : "",
        unknowns.length ? `incomplete/unsupported pricing evidence: ${unknowns.join("; ")}` : "",
        "OpenRouter uses -1 for routing/meta models whose price is not a fixed per-token amount.",
      ].filter(Boolean).join("; ") + ".",
    };
  }

  if (hasPositive) {
    return {
      isFree: false,
      pricingClass: "paid",
      accessType: "free_through_aggregator",
      reason: `Positive published price(s): ${problems.join(", ")}. This does not establish account-specific access or billing.`,
    };
  }

  // The endpoint's reported prices are authoritative; optional absent
  // dimensions are not treated as additional charges.
  return {
    isFree: true,
    pricingClass: "zero_cost_inference",
    accessType: "free_through_aggregator",
    reason: "Zero-cost inference: reported prompt/completion and any other listed price dimensions are 0.",
  };
}

// ---------------------------------------------------------------------------
// HTTP: timeout + retry with exponential backoff (never hammer the provider)
// ---------------------------------------------------------------------------

export type FetchLike = (
  url: string,
  init?: unknown
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export class CollectorHttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "CollectorHttpError";
  }
}

export interface FetchOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseRetryMs?: number;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new CollectorHttpError("Request aborted", undefined, "abort"));
      },
      { once: true }
    );
  });
}

/**
 * Fetch a JSON endpoint with a hard timeout and exponential-backoff retries.
 * Retries on: network errors, HTTP 429 (honoring Retry-After), and 5xx.
 * Does NOT retry on 4xx (except 429) — those are permanent client errors.
 */
export async function fetchJsonWithRetry(url: string, opts: FetchOptions = {}): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRetries = opts.maxRetries ?? 3;
  const baseRetryMs = opts.baseRetryMs ?? 400;
  const doFetch: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    try {
      const res = await doFetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "freeai.today-collector/1.0 (+https://freeai.today)",
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status >= 500) {
        lastErr = new CollectorHttpError(`Upstream 5xx (${res.status})`, res.status);
      } else if (res.status === 429) {
        const retryAfter = res.headers.get("retry-after");
        const wait = retryAfter ? Number(retryAfter) * 1000 : baseRetryMs * Math.pow(2, attempt);
        lastErr = new CollectorHttpError(`Rate limited (429)`, 429);
        if (attempt < maxRetries) {
          await delay(Number.isFinite(wait) ? wait : baseRetryMs, opts.signal);
          continue;
        }
      } else if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new CollectorHttpError(`HTTP ${res.status}: ${body.slice(0, 200)}`, res.status);
      } else {
        return await res.json();
      }
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }

    if (attempt < maxRetries) {
      const backoff = baseRetryMs * Math.pow(2, attempt);
      await delay(backoff, opts.signal);
    }
  }
  throw lastErr instanceof Error ? lastErr : new CollectorHttpError("Request failed", undefined, lastErr);
}

// ---------------------------------------------------------------------------
// Parsing / validation of the raw catalog
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: unknown[] = value;
  return entries.filter((entry): entry is string => typeof entry === "string");
}

function parsePricing(value: unknown): OpenRouterPricing | undefined {
  if (!isRecord(value)) return undefined;
  // Preserve nested conditional overrides and future provider fields so a
  // newly billable dimension cannot be silently dropped before classification.
  return value as OpenRouterPricing;
}

function parseArchitecture(value: unknown): OpenRouterArchitecture | undefined {
  if (!isRecord(value)) return undefined;
  return {
    input_modalities: stringArray(value.input_modalities),
    output_modalities: stringArray(value.output_modalities),
    modality: optionalString(value.modality),
    instruct_type: optionalString(value.instruct_type),
    tokenizer: optionalString(value.tokenizer),
  };
}

function parseTopProvider(value: unknown): OpenRouterTopProvider | undefined {
  if (!isRecord(value)) return undefined;
  return {
    is_moderated: typeof value.is_moderated === "boolean" ? value.is_moderated : undefined,
    context_length: optionalNumber(value.context_length),
    max_completion_tokens: optionalNumber(value.max_completion_tokens),
  };
}

function parseReasoning(value: unknown): OpenRouterReasoning | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  return {
    default_enabled: typeof value.default_enabled === "boolean" ? value.default_enabled : undefined,
    default_effort: optionalString(value.default_effort),
  };
}

function parseOpenRouterModel(value: unknown): OpenRouterModel {
  if (!isRecord(value)) return { id: "", name: "" };
  const requestLimits = value.per_request_limits;
  const links = value.links;
  let perRequestLimits: OpenRouterModel["per_request_limits"];
  if (requestLimits === null) {
    perRequestLimits = null;
  } else if (isRecord(requestLimits)) {
    perRequestLimits = {
      completion_tokens: optionalNumber(requestLimits.completion_tokens),
      prompt_tokens: optionalNumber(requestLimits.prompt_tokens),
    };
  }
  let parsedLinks: OpenRouterModel["links"];
  if (isRecord(links)) {
    parsedLinks = { details: optionalString(links.details) };
  }
  const voices = value.supported_voices;
  const supportedVoices = voices === null ? null : stringArray(voices);
  const expirationDate = value.expiration_date;
  const knowledgeCutoff = value.knowledge_cutoff;
  return {
    id: optionalString(value.id) ?? "",
    name: optionalString(value.name) ?? "",
    canonical_slug: optionalString(value.canonical_slug),
    context_length: optionalNumber(value.context_length),
    created: optionalNumber(value.created),
    description: optionalString(value.description),
    architecture: parseArchitecture(value.architecture),
    pricing: parsePricing(value.pricing),
    top_provider: parseTopProvider(value.top_provider),
    per_request_limits: perRequestLimits,
    supported_parameters: stringArray(value.supported_parameters),
    supported_voices: supportedVoices,
    reasoning: parseReasoning(value.reasoning),
    links: parsedLinks,
    expiration_date: expirationDate === null || typeof expirationDate === "string"
      ? expirationDate
      : undefined,
    knowledge_cutoff: knowledgeCutoff === null || typeof knowledgeCutoff === "string"
      ? knowledgeCutoff
      : undefined,
  };
}

export function parseCatalog(json: unknown): OpenRouterModel[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new CollectorHttpError("Malformed catalog: missing `data` array");
  }
  const entries: unknown[] = json.data;
  return entries.map(parseOpenRouterModel);
}

export function authorOf(modelId: string): string {
  const slash = modelId.indexOf("/");
  return slash > -1 ? modelId.slice(0, slash) : modelId;
}

// ---------------------------------------------------------------------------
// Normalization into FreeAI.today's internal schema
// ---------------------------------------------------------------------------

export interface NormalizedModelRow {
  id: string;
  name: string;
  providerId: string; // original upstream provider label (author), denormalized
  author: string;
  family: string | null;
  version: string | null;
  releaseDate: string | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  inputModalities: string[];
  outputModalities: string[];
  visionSupport: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  reasoningSupport: boolean;
  isOpenSource: boolean;
  description: string | null;
  officialPageUrl: string | null;
}

export interface NormalizedAvailabilityRow {
  id: string;
  modelId: string;
  providerId: string;
  accessType: AccessType;
  status: AvailabilityStatus;
  confidence: VerificationConfidence;
  isFree: boolean;
  pricingClass: FreeClassification["pricingClass"];
  free: FreeClassification;
  inputPricePerMillion: number | null;
  outputPricePerMillion: number | null;
  freeQuotaValue?: number | null;
  freeQuotaUnit?: string | null;
  freeQuotaPeriod?: string | null;
  rateLimitRpm: number | null;
  rateLimitTpm: number | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  requiresApiKey: boolean;
  requiresPaymentMethod: boolean;
  paymentRequirementKnown: boolean;
  requiresSignup: boolean;
  expiresAt: string | null;
  sourceUrl: string | null;
  sourceType: string | null;
  sourceTitle: string | null;
  apiFormat: string;
  collectionMode: CollectionMode;
}

export interface NormalizedModel<TRaw = OpenRouterModel> {
  model: NormalizedModelRow;
  availability: NormalizedAvailabilityRow | null; // null when the model is NOT free
  isFree: boolean;
  free: FreeClassification;
  raw: TRaw;
}

/** Turn one raw OpenRouter model into our internal normalized shape. */
export function normalizeModel(raw: OpenRouterModel, providerId: string = OPENROUTER_PROVIDER_ID): NormalizedModel {
  const slug = raw.canonical_slug ?? raw.id;
  const modelId = `${providerId}__${raw.id}`;
  const availId = `${modelId}__${providerId}`;
  const author = authorOf(raw.id);

  const arch = raw.architecture ?? {};
  const inputModalities = (arch.input_modalities ?? []).map((m) => String(m).toLowerCase());
  const outputModalities = (arch.output_modalities ?? []).map((m) => String(m).toLowerCase());
  const supported = raw.supported_parameters ?? [];

  const free = classifyPricing(raw.pricing);

  const contextWindow = raw.context_length ?? raw.top_provider?.context_length ?? null;
  const releaseDate = raw.created ? new Date(raw.created * 1000).toISOString().slice(0, 10) : null;

  const model: NormalizedModelRow = {
    id: modelId,
    name: raw.name ?? raw.id,
    providerId: author,
    author,
    family: author,
    version: raw.id.includes(":") ? raw.id.split(":").slice(1).join(":") || null : null,
    releaseDate,
    contextWindow,
    maxOutputTokens: raw.top_provider?.max_completion_tokens ?? null,
    inputModalities,
    outputModalities,
    // "Vision" means the model can *accept images as input* (multimodal
    // understanding) — keyed off input_modalities, NOT output_modalities
    // (which would only be true for image-generation models).
    visionSupport: inputModalities.includes("image"),
    toolCalling: supported.includes("tools") || supported.includes("tool_choice"),
    structuredOutput: supported.includes("response_format"),
    reasoningSupport: raw.reasoning?.default_enabled === true,
    isOpenSource:
      author.startsWith("mistral") ||
      author.startsWith("meta-llama") ||
      author.startsWith("qwen") ||
      author.startsWith("google"),
    description: raw.description ?? null,
    officialPageUrl: `${OPENROUTER_MODELS_PAGE}/${encodeURIComponent(slug)}`,
  };

  let availability: NormalizedAvailabilityRow | null = null;
  if (free.isFree) {
    // OpenRouter's catalog does NOT publish reliable per-model rate limits,
    // request caps, or token quotas. "Free" here means zero-cost inference only —
    // it must NOT be read as "unlimited". Record that explicitly so the UI never
    // implies unrestricted usage.
    const freeWithLimitsNote: FreeClassification = {
      ...free,
      reason: `${free.reason} Free inference pricing; usage limits (rate/request/token caps) are not specified by the source.`,
    };
    availability = {
      id: availId,
      modelId,
      providerId,
      accessType: free.accessType,
      status: "available",
      confidence: "likely",
      isFree: true,
      pricingClass: free.pricingClass,
      free: freeWithLimitsNote,
      inputPricePerMillion: pricePerMillion(raw.pricing?.prompt),
      outputPricePerMillion: pricePerMillion(raw.pricing?.completion),
      rateLimitRpm: null,
      rateLimitTpm: null,
      dailyLimit: null,
      monthlyLimit: null,
       requiresApiKey: true,
       requiresPaymentMethod: false,
       paymentRequirementKnown: false,
       requiresSignup: true,
      expiresAt: raw.expiration_date ?? null,
      sourceUrl: `${OPENROUTER_MODELS_PAGE}/${encodeURIComponent(slug)}`,
      sourceType: "official_docs",
      sourceTitle: "OpenRouter",
      apiFormat: "openai_chat_completions",
      collectionMode: "live",
    };
  }

  return { model, availability, isFree: free.isFree, free, raw };
}

// ---------------------------------------------------------------------------
// Collector (implements the shared Collector contract; OpenRouter exposes the
// whole catalog in one call, discovered inline).
// ---------------------------------------------------------------------------

export class OpenRouterCollector {
  readonly id = OPENROUTER_PROVIDER_ID;
  readonly displayName = "OpenRouter";

  /** Fetch + parse the live catalog. Throws (without side effects) on failure. */
  async fetchCatalog(opts: FetchOptions = {}): Promise<OpenRouterModel[]> {
    const json = await fetchJsonWithRetry(OPENROUTER_MODELS_URL, opts);
    return parseCatalog(json);
  }
}
