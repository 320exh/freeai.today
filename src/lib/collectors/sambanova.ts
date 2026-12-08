import type {
  AccessType,
  AvailabilityStatus,
  ClaimEvidenceObservation,
  CollectionMode,
  VerificationConfidence,
} from "../types";
import type { Collector, NormalizedAvailability, RawModelListing, RawPricing } from "./types";
import {
  CollectorHttpError,
  fetchJsonWithRetry,
  type FetchLike,
  type FetchOptions,
  type FreeClassification,
  type NormalizedAvailabilityRow,
  type NormalizedModel,
  type NormalizedModelRow,
} from "./openrouter";

// ---------------------------------------------------------------------------
// SambaNova Cloud — direct-provider Free Tier.
//
// Published Free Tier inclusion/limits come from SambaNova's official table.
// The authenticated GET /v1/models catalog is account-scoped and reports model
// listing only; it does not establish the account tier or linked-payment status.
// A route is emitted when a model appears in both sources, but no account
// eligibility, per-token price, account-specific quota, or inference success is
// inferred from that intersection.
//
// SambaNova labels all SambaCloud models Preview/evaluation-only, not for
// production, and subject to removal at short notice.
// ---------------------------------------------------------------------------

export const SAMBANOVA_PROVIDER_ID = "sambanova";
export const SAMBANOVA_API_BASE = "https://api.sambanova.ai/v1";
export const SAMBANOVA_MODELS_API_URL = `${SAMBANOVA_API_BASE}/models`;
export const SAMBANOVA_MODELS_DOC_URL =
  "https://docs.sambanova.ai/docs/en/models/sambacloud-models.md";
export const SAMBANOVA_RATE_LIMITS_URL =
  "https://docs.sambanova.ai/docs/en/models/rate-limits.md";
export const SAMBANOVA_OPENAPI_URL =
  "https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json";

export const SAMBANOVA_SOURCE_MODELS_ID = "src-sambanova-models";
export const SAMBANOVA_SOURCE_API_ID = "src-sambanova-models-api";
export const SAMBANOVA_SOURCE_RATELIMITS_ID = "src-sambanova-rate-limits";

export const SAMBANOVA_CLAIM_TTL_MS = 6 * 60 * 60 * 1000;
export const SAMBANOVA_SNAPSHOT_DATE = "2026-12-08";

export interface SambaNovaFreeTierEntry {
  id: string;
  developer: string;
  rpm: number;
  rpd: number;
  tpd: number;
}

/** Positive free evidence is the explicit SambaNova Free Tier documentation table. */
export const SAMBANOVA_FREE_TIER: Record<string, SambaNovaFreeTierEntry> = {
  "gpt-oss-120b": {
    id: "gpt-oss-120b",
    developer: "OpenAI",
    rpm: 20,
    rpd: 20,
    tpd: 200_000,
  },
  "gemma-4-31B-it": {
    id: "gemma-4-31B-it",
    developer: "Google",
    rpm: 20,
    rpd: 20,
    tpd: 200_000,
  },
};

export interface SambaNovaModel {
  id: string;
  owned_by?: string;
  context_length?: number | null;
  max_completion_tokens?: number | null;
}

/** Bundled official-source snapshot used when no API key is configured. */
export const SAMBANOVA_CATALOG_SNAPSHOT: SambaNovaModel[] = [
  { id: "gpt-oss-120b", owned_by: "OpenAI", context_length: 128_000 },
  { id: "gemma-4-31B-it", owned_by: "Google", context_length: 128_000 },
];

export interface SambaNovaCatalogResponse {
  data: SambaNovaModel[];
}

export interface SambaNovaFreeTierParseResult {
  status: "parsed" | "empty" | "partial" | "failed";
  entries: SambaNovaFreeTierEntry[];
  error?: string;
}

export interface SambaNovaModelsDocumentResult {
  status: "parsed" | "failed";
  modelIds: string[];
  previewRestriction: "confirmed" | "unknown";
  capacityRestriction: "confirmed" | "unknown";
  error?: string;
}

export type SambaNovaFetchOptions = FetchOptions;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown, field: string, modelId: string): number | undefined {
  if (value == null) return undefined;
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new CollectorHttpError(`Malformed catalog: invalid ${field} for ${modelId}`);
  }
  return Number(value);
}

/** Strictly validate the documented `{ data: [...] }` model-list response. */
export function parseSambaNovaCatalog(json: unknown): SambaNovaModel[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new CollectorHttpError("Malformed SambaNova catalog: missing `data` array");
  }
  if (json.data.length === 0) {
    throw new CollectorHttpError("Empty SambaNova catalog; refusing to remove existing routes");
  }

  const seen = new Set<string>();
  const models: SambaNovaModel[] = [];
  for (const value of json.data) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) {
      throw new CollectorHttpError("Malformed SambaNova catalog entry: missing model id");
    }
    const id = value.id.trim();
    if (seen.has(id)) {
      throw new CollectorHttpError(`Malformed SambaNova catalog: duplicate model id ${id}`);
    }
    seen.add(id);
    models.push({
      id,
      owned_by: typeof value.owned_by === "string" ? value.owned_by : undefined,
      context_length: positiveInteger(value.context_length, "context_length", id),
      max_completion_tokens: positiveInteger(value.max_completion_tokens, "max_completion_tokens", id),
    });
  }
  return models;
}

function parseDocInteger(value: string): number | null {
  const normalized = value.replace(/,/g, "").replace(/[`*_]/g, "").trim();
  if (!/^\d+$/.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function markdownCells(line: string): string[] {
  const stripped = line.trim().replace(/^>\s?/, "");
  if (!stripped.startsWith("|")) return [];
  return stripped
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.replace(/[`*_]/g, "").trim());
}

/**
 * Parse only the Free Tier table, and require a following official section
 * boundary. A truncated/malformed document must never be treated as an empty
 * free set and deactivate existing routes.
 */
export function parseSambaNovaFreeTierMarkdown(markdown: string): SambaNovaFreeTierParseResult {
  if (!markdown.trim()) return { status: "failed", entries: [], error: "Empty rate-limits document" };

  const tabMarker = "[tab] Free Tier";
  const markerIndex = markdown.indexOf(tabMarker);
  if (markerIndex < 0) {
    return { status: "failed", entries: [], error: "Free Tier tab marker not found" };
  }

  const sectionStart = markerIndex + tabMarker.length;
  const tail = markdown.slice(sectionStart);
  const boundary = /^(?:\*\*\*|##\s)/m.exec(tail);
  if (!boundary || boundary.index == null) {
    return { status: "partial", entries: [], error: "Free Tier table has no following section boundary" };
  }

  const section = tail.slice(0, boundary.index);
  const tableLines = section.split(/\r?\n/).map(markdownCells).filter((cells) => cells.length > 0);
  const headerIndex = tableLines.findIndex((cells) =>
    cells.some((cell) => cell.toLowerCase() === "model id"),
  );
  if (headerIndex < 0) {
    return { status: "failed", entries: [], error: "Free Tier table header not found" };
  }

  const header = tableLines[headerIndex].map((cell) => cell.toLowerCase());
  const modelIndex = header.indexOf("model id");
  const rpmIndex = header.indexOf("rpm");
  const rpdIndex = header.indexOf("rpd");
  const tpdIndex = header.indexOf("tpd");
  if ([modelIndex, rpmIndex, rpdIndex, tpdIndex].some((index) => index < 0)) {
    return { status: "failed", entries: [], error: "Free Tier table is missing Model ID, RPM, RPD, or TPD columns" };
  }

  const entries: SambaNovaFreeTierEntry[] = [];
  const seen = new Set<string>();
  for (const cells of tableLines.slice(headerIndex + 1)) {
    // Markdown separator row.
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;

    const id = cells[modelIndex]?.trim();
    if (!id) return { status: "partial", entries: [], error: "Free Tier table contains a row without a model id" };
    const rpm = parseDocInteger(cells[rpmIndex] ?? "");
    const rpd = parseDocInteger(cells[rpdIndex] ?? "");
    const tpd = parseDocInteger(cells[tpdIndex] ?? "");
    if (rpm == null || rpd == null || tpd == null) {
      return { status: "partial", entries: [], error: `Free Tier table has an invalid quota row for ${id}` };
    }
    if (seen.has(id)) {
      return { status: "failed", entries: [], error: `Free Tier table repeats model ${id}` };
    }
    seen.add(id);
    const developerIndex = header.findIndex((cell) => cell === "developer");
    entries.push({
      id,
      developer: developerIndex < 0 ? "" : (cells[developerIndex] ?? ""),
      rpm,
      rpd,
      tpd,
    });
  }

  if (entries.length === 0) {
    return { status: "empty", entries: [], error: "Free Tier table contains no model rows" };
  }
  return { status: "parsed", entries };
}

/** Parse the official model table and the two independently worded restrictions. */
export function parseSambaNovaModelsMarkdown(markdown: string): SambaNovaModelsDocumentResult {
  if (!markdown.trim()) {
    return {
      status: "failed",
      modelIds: [],
      previewRestriction: "unknown",
      capacityRestriction: "unknown",
      error: "Empty SambaCloud models document",
    };
  }

  const lines = markdown.split(/\r?\n/);
  const tableLines = lines.map(markdownCells);
  const headerIndex = tableLines.findIndex((cells) =>
    cells.some((cell) => cell.toLowerCase() === "model id"),
  );
  if (headerIndex < 0) {
    return {
      status: "failed",
      modelIds: [],
      previewRestriction: "unknown",
      capacityRestriction: "unknown",
      error: "SambaCloud model table header not found",
    };
  }

  const modelIndex = tableLines[headerIndex].findIndex(
    (cell) => cell.toLowerCase() === "model id",
  );
  const modelIds: string[] = [];
  for (const cells of tableLines.slice(headerIndex + 1)) {
    if (cells.length === 0) break;
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const id = cells[modelIndex]?.trim();
    if (!id) {
      return {
        status: "failed",
        modelIds: [],
        previewRestriction: "unknown",
        capacityRestriction: "unknown",
        error: "SambaCloud model table contains a row without a model ID",
      };
    }
    if (modelIds.includes(id)) {
      return {
        status: "failed",
        modelIds: [],
        previewRestriction: "unknown",
        capacityRestriction: "unknown",
        error: `SambaCloud model table repeats model ${id}`,
      };
    }
    modelIds.push(id);
  }
  if (modelIds.length === 0) {
    return {
      status: "failed",
      modelIds: [],
      previewRestriction: "unknown",
      capacityRestriction: "unknown",
      error: "SambaCloud model table contains no model rows",
    };
  }

  const normalized = markdown.replace(/\s+/g, " ").replace(/\*/g, "");
  const previewRestriction =
    /All SambaCloud models are Preview models: they are intended for evaluation purposes and developer experimentation only, and should not be used in production environments/i.test(
      normalized,
    )
      ? "confirmed"
      : "unknown";
  const capacityRestriction =
    /These models have limited capacity and may be removed at short notice/i.test(normalized)
      ? "confirmed"
      : "unknown";

  return {
    status: "parsed",
    modelIds,
    previewRestriction,
    capacityRestriction,
  };
}

export function getSambaNovaClaimEvidence(
  modelId: string,
  catalog: SambaNovaModel[],
  freeTierEntries: SambaNovaFreeTierEntry[],
  modelsDocument: SambaNovaModelsDocumentResult,
): ClaimEvidenceObservation[] {
  const catalogModel = catalog.find((model) => model.id === modelId);
  const freeTierEntry = freeTierEntries.find((entry) => entry.id === modelId);
  const docsListExactId = modelsDocument.modelIds.includes(modelId);
  const previewConfirmed =
    docsListExactId && modelsDocument.previewRestriction === "confirmed";
  const capacityConfirmed =
    docsListExactId && modelsDocument.capacityRestriction === "confirmed";

  return [
    {
      claimKey: "catalog_listing",
      value: {
        exactModelId: modelId,
        listed: catalogModel !== undefined,
        scope: "configured_api_key_catalog",
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_API_ID,
      sourceUrl: SAMBANOVA_MODELS_API_URL,
      sourceTitle: "SambaNova — authenticated account catalog (account-scoped)",
      confidence: "verified",
    },
    {
      claimKey: "free_plan_inclusion",
      value: {
        exactModelId: modelId,
        included: freeTierEntry !== undefined,
        scope: "published_free_tier",
        rateLimits: freeTierEntry
          ? {
              rpm: freeTierEntry.rpm,
              rpd: freeTierEntry.rpd,
              tpd: freeTierEntry.tpd,
              tpdUnit: "tokens/day",
            }
          : null,
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_RATELIMITS_ID,
      sourceUrl: SAMBANOVA_RATE_LIMITS_URL,
      sourceTitle: "SambaNova — published Free Tier rate limits",
      confidence: "verified",
    },
    {
      claimKey: "preview_restriction",
      value: {
        exactModelId: modelId,
        status: previewConfirmed ? "confirmed" : "unknown",
        preview: previewConfirmed ? true : null,
        evaluationOnly: previewConfirmed ? true : null,
        productionUseAllowed: previewConfirmed ? false : null,
        reason: previewConfirmed
          ? "The official model page labels this exact listed model Preview, for evaluation/developer experimentation only, and not for production."
          : "The checked model page did not establish the Preview restriction for this exact model ID.",
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_MODELS_ID,
      sourceUrl: SAMBANOVA_MODELS_DOC_URL,
      sourceTitle: "SambaNova — SambaCloud models",
      confidence: previewConfirmed ? "verified" : "unverified",
    },
    {
      claimKey: "capacity_restriction",
      value: {
        exactModelId: modelId,
        status: capacityConfirmed ? "confirmed" : "unknown",
        limitedCapacity: capacityConfirmed ? true : null,
        mayBeRemovedAtShortNotice: capacityConfirmed ? true : null,
        reason: capacityConfirmed
          ? "The official model page says SambaCloud Preview models have limited capacity and may be removed at short notice."
          : "The checked model page did not establish the capacity/removal notice for this exact model ID.",
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_MODELS_ID,
      sourceUrl: SAMBANOVA_MODELS_DOC_URL,
      sourceTitle: "SambaNova — SambaCloud models",
      confidence: capacityConfirmed ? "verified" : "unverified",
    },
    {
      claimKey: "account_eligibility",
      value: {
        exactModelId: modelId,
        status: "unknown",
        evaluation: "checked",
        accountTier: "unknown",
        paymentMethod: "unknown",
        reason:
          "The authenticated model catalog does not expose account tier or linked-payment status; neither was inferred from the published Free Tier table.",
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_API_ID,
      sourceUrl: SAMBANOVA_MODELS_API_URL,
      sourceTitle: "SambaNova — authenticated account catalog (account-scoped)",
      confidence: "verified",
    },
    {
      claimKey: "pricing",
      value: {
        exactModelId: modelId,
        classification: "unknown",
        perTokenPricing: "unknown",
        evaluation: "checked",
        reason:
          "The checked Free Tier rate-limits source publishes usage limits, not per-token prices.",
      },
      freshnessTtlMs: SAMBANOVA_CLAIM_TTL_MS,
      sourceId: SAMBANOVA_SOURCE_RATELIMITS_ID,
      sourceUrl: SAMBANOVA_RATE_LIMITS_URL,
      sourceTitle: "SambaNova — Free Tier rate limits (not a pricing schedule)",
      confidence: "verified",
    },
  ];
}

function authenticatedFetch(fetchImpl: FetchLike, apiKey: string): FetchLike {
  return (url, init) => {
    const request = isRecord(init) ? init : {};
    const existingHeaders = isRecord(request.headers) ? request.headers : {};
    return fetchImpl(url, {
      ...request,
      headers: {
        ...existingHeaders,
        Authorization: `Bearer ${apiKey}`,
      },
    });
  };
}

export async function fetchSambaNovaCatalog(
  apiKey: string,
  opts: SambaNovaFetchOptions = {},
): Promise<SambaNovaModel[]> {
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const json = await fetchJsonWithRetry(SAMBANOVA_MODELS_API_URL, {
    ...opts,
    fetchImpl: authenticatedFetch(fetchImpl, apiKey),
  });
  return parseSambaNovaCatalog(json);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CollectorHttpError("Request aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new CollectorHttpError("Request aborted"));
      },
      { once: true },
    );
  });
}

async function fetchSambaNovaMarkdown(
  url: string,
  label: string,
  opts: SambaNovaFetchOptions = {},
): Promise<string> {
  const doFetch = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxRetries = opts.maxRetries ?? 3;
  const baseRetryMs = opts.baseRetryMs ?? 400;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abortFromCaller = () => controller.abort();
    opts.signal?.addEventListener("abort", abortFromCaller, { once: true });
    try {
      const response = await doFetch(url, {
        method: "GET",
        headers: {
          Accept: "text/markdown, text/plain",
          "User-Agent": "freeai.today-collector/1.0 (+https://freeai.today)",
        },
        signal: controller.signal,
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < maxRetries) {
          const retryAfter = response.headers.get("retry-after");
          const waitMs = retryAfter ? Number(retryAfter) * 1000 : baseRetryMs * 2 ** attempt;
          await wait(Number.isFinite(waitMs) ? Math.max(0, waitMs) : baseRetryMs, opts.signal);
          continue;
        }
        throw new CollectorHttpError(`${label} document HTTP ${response.status}`, response.status);
      }
      if (!response.ok) {
        throw new CollectorHttpError(`${label} document HTTP ${response.status}`, response.status);
      }
      const markdown = await response.text();
      if (!markdown.trim()) throw new CollectorHttpError(`${label} document returned an empty body`);
      return markdown;
    } catch (error) {
      if (attempt >= maxRetries || (error instanceof CollectorHttpError && error.status != null && error.status < 500 && error.status !== 429)) {
        throw error;
      }
      if (opts.signal?.aborted) throw new CollectorHttpError("Request aborted");
      await wait(baseRetryMs * 2 ** attempt, opts.signal);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", abortFromCaller);
    }
  }
  throw new CollectorHttpError(`Unable to fetch SambaNova ${label} document`);
}

export function fetchSambaNovaFreeTierMarkdown(
  opts: SambaNovaFetchOptions = {},
): Promise<string> {
  return fetchSambaNovaMarkdown(SAMBANOVA_RATE_LIMITS_URL, "rate-limits", opts);
}

export function fetchSambaNovaModelsMarkdown(
  opts: SambaNovaFetchOptions = {},
): Promise<string> {
  return fetchSambaNovaMarkdown(SAMBANOVA_MODELS_DOC_URL, "models", opts);
}

const MODEL_DETAILS: Record<string, {
  name: string;
  family: string;
  contextWindow: number | null;
  inputModalities: string[];
  outputModalities: string[];
  openSource: boolean;
}> = {
  "gpt-oss-120b": {
    name: "GPT OSS 120B",
    family: "gpt-oss",
    contextWindow: 128_000,
    inputModalities: ["text"],
    outputModalities: ["text"],
    openSource: false,
  },
  "gemma-4-31B-it": {
    name: "Gemma 4 31B IT",
    family: "gemma-4",
    contextWindow: 128_000,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    openSource: false,
  },
};

export function normalizeSambaNovaModel(
  raw: SambaNovaModel,
  freeEntry: SambaNovaFreeTierEntry | null | undefined = SAMBANOVA_FREE_TIER[raw.id] ?? null,
  collectionMode: CollectionMode = "frozen",
): NormalizedModel<SambaNovaModel> {
  const id = raw.id;
  const modelId = id;
  const details = MODEL_DETAILS[id] ?? {
    name: id,
    family: id.replace(/[-_][^-_]+$/, "") || id,
    contextWindow: null,
    inputModalities: ["text"],
    outputModalities: ["text"],
    openSource: false,
  };
  const isFree = !!freeEntry;
  const confidence: VerificationConfidence = "likely";
  const free: FreeClassification = isFree
    ? {
        isFree: true,
        pricingClass: "free_tier",
        accessType: "direct_api",
        reason:
          `SambaNova's published Free Tier table lists ${id}; its limits are published plan limits, not an account-specific quota. ` +
          "Configured-account Free Tier eligibility and linked payment method are unverified. " +
          "Per-token pricing and successful inference are not established by the limits table. " +
          "See the separate catalog, Free Tier, Preview, and capacity observations.",
      }
    : {
        isFree: false,
        pricingClass: "unknown",
        accessType: "direct_api",
        reason: "Not listed in SambaNova's official Free Tier rate-limits table; free access is not asserted.",
      };

  const model: NormalizedModelRow = {
    id: modelId,
    name: details.name,
    providerId: SAMBANOVA_PROVIDER_ID,
    author: freeEntry?.developer || raw.owned_by || SAMBANOVA_PROVIDER_ID,
    family: details.family,
    version: null,
    releaseDate: null,
    contextWindow: raw.context_length ?? details.contextWindow,
    maxOutputTokens: raw.max_completion_tokens ?? null,
    inputModalities: details.inputModalities,
    outputModalities: details.outputModalities,
    visionSupport: details.inputModalities.includes("image"),
    toolCalling: false,
    structuredOutput: false,
    reasoningSupport: false,
    isOpenSource: details.openSource,
    description: isFree
      ? "SambaCloud Preview model for evaluation and developer experimentation; not for production."
      : null,
    officialPageUrl: SAMBANOVA_MODELS_DOC_URL,
  };

  let availability: NormalizedAvailabilityRow | null = null;
  if (freeEntry) {
    availability = {
      id: `${modelId}__${SAMBANOVA_PROVIDER_ID}`,
      modelId,
      providerId: SAMBANOVA_PROVIDER_ID,
      accessType: "direct_api" as AccessType,
      status: "available" as AvailabilityStatus,
      confidence,
      isFree: true,
      pricingClass: "free_tier",
      free,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      // The published tier limits are kept in claim evidence so the UI/API
      // cannot present them as this configured account's actual quota.
      freeQuotaValue: null,
      freeQuotaUnit: null,
      freeQuotaPeriod: null,
      rateLimitRpm: null,
      rateLimitTpm: null,
      dailyLimit: null,
      monthlyLimit: null,
      requiresApiKey: true,
      requiresPaymentMethod: false,
      paymentRequirementKnown: false,
      requiresSignup: true,
      expiresAt: null,
      sourceUrl: SAMBANOVA_RATE_LIMITS_URL,
      sourceType: "official_docs",
      sourceTitle: "SambaNova Cloud Free Tier",
      apiFormat: "openai_chat_completions",
      collectionMode,
    };
  }

  return { model, availability, isFree, free, raw };
}

export class SambaNovaCollector implements Collector {
  readonly id = SAMBANOVA_PROVIDER_ID;
  readonly displayName = "SambaNova Cloud";

  private live = false;
  private catalog: SambaNovaModel[] = [];
  private freeTier: SambaNovaFreeTierEntry[] = Object.values(SAMBANOVA_FREE_TIER);
  private modelsDocument: SambaNovaModelsDocumentResult | null = null;

  isLive(): boolean {
    return this.live;
  }

  async prepareLive(apiKey: string, opts: SambaNovaFetchOptions = {}): Promise<void> {
    const [catalog, markdown, modelsMarkdown] = await Promise.all([
      fetchSambaNovaCatalog(apiKey, opts),
      fetchSambaNovaFreeTierMarkdown(opts),
      fetchSambaNovaModelsMarkdown(opts),
    ]);
    const parsed = parseSambaNovaFreeTierMarkdown(markdown);
    if (parsed.status !== "parsed") {
      throw new CollectorHttpError(
        `Free Tier document parse ${parsed.status}${parsed.error ? `: ${parsed.error}` : ""}`,
      );
    }
    const modelsDocument = parseSambaNovaModelsMarkdown(modelsMarkdown);
    if (modelsDocument.status !== "parsed") {
      throw new CollectorHttpError(
        `SambaCloud models document parse failed${modelsDocument.error ? `: ${modelsDocument.error}` : ""}`,
      );
    }

    const catalogIds = new Set(catalog.map((model) => model.id));
    if (
      !parsed.entries.some(
        (entry) => catalogIds.has(entry.id) && modelsDocument.modelIds.includes(entry.id),
      )
    ) {
      throw new CollectorHttpError(
        "SambaNova Free Tier table, official models page, and authenticated catalog have no exact model IDs in common; refusing to mutate existing routes",
      );
    }

    this.catalog = catalog;
    this.freeTier = parsed.entries;
    this.modelsDocument = modelsDocument;
    this.live = true;
  }

  resetToSnapshot(): void {
    this.live = false;
    this.catalog = [];
    this.freeTier = Object.values(SAMBANOVA_FREE_TIER);
    this.modelsDocument = null;
  }

  getCatalogModels(): SambaNovaModel[] {
    return this.live ? this.catalog : SAMBANOVA_CATALOG_SNAPSHOT;
  }

  getModelsDocument(): SambaNovaModelsDocumentResult | null {
    return this.modelsDocument;
  }

  getFreeTierEntries(): SambaNovaFreeTierEntry[] {
    return this.freeTier;
  }

  normalizeRecord(raw: SambaNovaModel): NormalizedModel<SambaNovaModel> {
    return normalizeSambaNovaModel(
      raw,
      this.freeTier.find((entry) => entry.id === raw.id) ?? null,
      this.live ? "live" : "frozen",
    );
  }

  async discover(): Promise<RawModelListing[]> {
    return this.getCatalogModels().map((model) => ({
      externalId: model.id,
      displayName: MODEL_DETAILS[model.id]?.name ?? model.id,
      family: MODEL_DETAILS[model.id]?.family ?? model.id,
    }));
  }

  async fetchPricing(externalId: string): Promise<RawPricing | null> {
    const entry = this.freeTier.find((candidate) => candidate.id === externalId);
    if (!entry) return null;
    return {
      externalId,
      freeAccess: true,
      accessType: "direct_api",
      status: "available",
      freeQuotaValue: null,
      freeQuotaUnit: null,
      freeQuotaPeriod: null,
      requiresApiKey: true,
      requiresSignup: true,
      sourceUrl: SAMBANOVA_RATE_LIMITS_URL,
      sourceTitle: "SambaNova Cloud Free Tier",
      sourceType: "official_docs",
    };
  }

  normalize(externalId: string, raw: RawPricing): NormalizedAvailability {
    const entry = this.freeTier.find((candidate) => candidate.id === externalId);
    return {
      id: `${externalId}__${SAMBANOVA_PROVIDER_ID}`,
      modelId: externalId,
      providerId: SAMBANOVA_PROVIDER_ID,
      externalId,
      freeAccess: !!raw.freeAccess && !!entry,
      accessType: raw.accessType ?? "direct_api",
      status: raw.status ?? "available",
      confidence: "likely",
      requiresPaymentMethod: raw.requiresPaymentMethod ?? false,
      paymentRequirementKnown: false,
      requiresApiKey: raw.requiresApiKey ?? true,
      requiresSignup: raw.requiresSignup ?? true,
      pricePerMillionIn: null,
      pricePerMillionOut: null,
      freeQuotaValue: null,
      freeQuotaUnit: null,
      freeQuotaPeriod: null,
      expiresAt: raw.expiresAt ?? null,
      sourceUrl: raw.sourceUrl ?? SAMBANOVA_RATE_LIMITS_URL,
      sourceTitle: raw.sourceTitle ?? "SambaNova Cloud Free Tier",
      sourceType: raw.sourceType ?? "official_docs",
    };
  }

  validate(availability: NormalizedAvailability): string[] {
    const issues: string[] = [];
    if (availability.freeAccess && !availability.accessType) issues.push("freeAccess set without accessType");
    if (availability.freeAccess && availability.requiresPaymentMethod) {
      issues.push("available but requires payment method while marked free");
    }
    if (availability.freeAccess && availability.freeQuotaUnit !== "tokens") {
      issues.push("SambaNova TPD quota must be represented in tokens/day");
    }
    if (availability.status === "available" && availability.requiresPaymentMethod) {
      issues.push("available but requires payment method");
    }
    return issues;
  }
}

export const sambaNovaCollector = new SambaNovaCollector();
