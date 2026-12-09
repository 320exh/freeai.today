import { getDb } from "../db";
import {
  OpenRouterCollector,
  normalizeModel,
  getOpenRouterClaimEvidence,
  getOpenRouterUnlistedEvidence,
  OPENROUTER_PROVIDER_ID,
  OPENROUTER_SOURCE_URL,
  type OpenRouterModel,
  type NormalizedModel,
} from "./openrouter";
import {
  GeminiCollector,
  normalizeModel as normalizeGeminiModel,
  GEMINI_PROVIDER_ID,
  GEMINI_CATALOG_SNAPSHOT,
  GEMINI_SOURCE_IDS,
  GEMINI_SOURCE_CATALOG_URL,
  GEMINI_SOURCE_PRICING_URL,
  GEMINI_SOURCE_DEPRECATIONS_URL,
  type GeminiModel,
} from "./gemini";
import {
  buildGeminiOfficialEvidence,
  GEMINI_EVIDENCE_MODEL_IDS,
  isGeminiLifecycleExplicitlyShutdown,
  isGeminiLifecycleServed,
} from "./gemini-evidence";
import {
  GroqCollector,
  GROQ_PROVIDER_ID,
  GROQ_CATALOG_SNAPSHOT,
  GROQ_CATALOG_API_URL,
  GROQ_SOURCE_CATALOG_API_ID,
  GROQ_SOURCE_MODELS_ID,
  GROQ_SOURCE_MODELS_URL,
  GROQ_SOURCE_PRICING_ID,
  GROQ_SOURCE_RATELIMITS_ID,
  GROQ_SOURCE_RATELIMITS_URL,
  type GroqModel,
} from "./groq";
import {
  SambaNovaCollector,
  getSambaNovaClaimEvidence,
  SAMBANOVA_PROVIDER_ID,
  SAMBANOVA_CATALOG_SNAPSHOT,
  SAMBANOVA_MODELS_DOC_URL,
  SAMBANOVA_RATE_LIMITS_URL,
  SAMBANOVA_SNAPSHOT_DATE,
  SAMBANOVA_SOURCE_MODELS_ID,
  SAMBANOVA_SOURCE_API_ID,
  SAMBANOVA_SOURCE_RATELIMITS_ID,
  type SambaNovaModel,
} from "./sambanova";
import { DbCollectorSink } from "./dbSink";
import type { FetchLike, FetchOptions } from "./openrouter";

const PREFIX = `${OPENROUTER_PROVIDER_ID}__`;
const SUFFIX = `__${OPENROUTER_PROVIDER_ID}`;

/** SQLite INTEGER booleans should compare equal to their normalized JS values. */
export function databaseBooleanMatches(value: unknown, expected: boolean): boolean {
  const actual = value === true || value === 1 || value === BigInt(1) || value === "1";
  return actual === expected;
}

function externalIdFromAvailId(aid: string): string {
  return aid.slice(PREFIX.length, aid.length - SUFFIX.length);
}

export interface CollectorRunReport {
  dryRun: boolean;
  status: "success" | "failed" | "partial";
  startedAt: string;
  finishedAt: string;
  collector: string;
  runId?: string;
  modelsDiscovered: number;
  freeModels: number;
  newModels: string[];
  existingModels: number;
  changedModels: { id: string; fields: string[] }[];
  newFreeRoutes: string[];
  changedFreeRoutes: { id: string; fields: string[] }[];
  reactivatedFreeRoutes: string[];
  removedFreeRoutes: string[];
  errors: string[];
  warnings: string[];
  errorMessage: string | null;
  modelsAdded: number;
  modelsChanged: number;
  modelsRemoved: number;
  freeRoutesAdded: number;
  freeRoutesRemoved: number;
  /** Expected exact-ID evidence for the health check; omitted when no live evaluation ran. */
  evidenceExpectations?: {
    exactModelIds: string[];
    claimKeys: string[];
  };
}

function setEvidenceExpectations(
  report: CollectorRunReport,
  exactModelIds: Iterable<string>,
  claimKeys: readonly string[],
): void {
  report.evidenceExpectations = {
    exactModelIds: [...new Set(exactModelIds)].sort(),
    claimKeys: [...claimKeys],
  };
}

export interface RunOptions {
  dryRun?: boolean;
  fetchImpl?: FetchLike;
  officialDocsFetchImpl?: FetchLike;
  now?: Date;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  apiKey?: string;
}

function uid(prefix: string): string {
  const now = Date.now();
  return `${prefix}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function rejectSnapshotWrite(
  sink: DbCollectorSink,
  report: CollectorRunReport,
  message: string,
): CollectorRunReport {
  report.status = "failed";
  report.errorMessage = message;
  report.errors.push(message);
  report.modelsDiscovered = 0;
  report.freeModels = 0;
  report.finishedAt = new Date().toISOString();
  sink.recordRun({
    id: uid("run"),
    collector: report.collector,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    status: "failed",
    dryRun: false,
    modelsDiscovered: 0,
    freeModels: 0,
    modelsAdded: 0,
    modelsChanged: 0,
    modelsRemoved: 0,
    freeRoutesAdded: 0,
    freeRoutesRemoved: 0,
    errorCount: report.errors.length,
    warningCount: report.warnings.length,
    errorMessage: message,
    summary: JSON.stringify(report, null, 2),
  });
  return report;
}

/**
 * Run the OpenRouter collector end-to-end.
 *
 * Failure safety: the network fetch happens FIRST and is the only risky step.
 * If it fails we record a `failed` run and return an error report WITHOUT
 * touching any model/availability/source rows — a provider outage can never
 * wipe or falsify existing data.
 *
 * Idempotency: the sink only writes history when something actually changed,
 * so running twice against an unchanged catalog is a no-op (no duplicates).
 */
export async function runOpenRouterCollector(opts: RunOptions = {}): Promise<CollectorRunReport> {
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  const dryRun = !!opts.dryRun;
  const sink = new DbCollectorSink(now);
  const collector = new OpenRouterCollector();

  const report: CollectorRunReport = {
    dryRun,
    status: "success",
    startedAt,
    finishedAt: startedAt,
    collector: OPENROUTER_PROVIDER_ID,
    modelsDiscovered: 0,
    freeModels: 0,
    newModels: [],
    existingModels: 0,
    changedModels: [],
    newFreeRoutes: [],
    changedFreeRoutes: [],
    reactivatedFreeRoutes: [],
    removedFreeRoutes: [],
    errors: [],
    warnings: [],
    errorMessage: null,
    modelsAdded: 0,
    modelsChanged: 0,
    modelsRemoved: 0,
    freeRoutesAdded: 0,
    freeRoutesRemoved: 0,
  };

  let rawModels: OpenRouterModel[];
  try {
    const fetchOpts: FetchOptions = {
      timeoutMs: opts.timeoutMs ?? 15_000,
      maxRetries: opts.maxRetries ?? 3,
      fetchImpl: opts.fetchImpl,
      signal: opts.signal,
    };
    rawModels = await collector.fetchCatalog(fetchOpts);
  } catch (err) {
    report.status = "failed";
    report.errorMessage = err instanceof Error ? err.message : String(err);
    report.errors.push(report.errorMessage);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: OPENROUTER_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: 0,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  report.modelsDiscovered = rawModels.length;

  // --- Failure-safety sanity guard (Scenario E: partial/truncated response) ---
  // If a previous successful run discovered a substantially larger catalog and this
  // run returns far fewer models, the response is likely truncated or a
  // partial/error payload. We must NOT mass-remove or mutate existing live data on
  // a suspicious response — report it and bail out so existing availability stays
  // intact. (Cold start / first run has no previous count, so it is never guarded.)
  const prevRun = getDb()
    .prepare(
      "SELECT models_discovered FROM collector_runs WHERE collector = ? AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1"
    )
    .get(OPENROUTER_PROVIDER_ID);
  const prevCount = prevRun ? Number(prevRun.models_discovered) : 0;
  const existingActiveRoute = getDb()
    .prepare("SELECT 1 AS found FROM availability WHERE provider_id = ? AND data_origin = ? AND is_active = 1 LIMIT 1")
    .get(OPENROUTER_PROVIDER_ID, "live_collector");
  const SUSPICIOUS_EMPTY = rawModels.length === 0 && !!existingActiveRoute;
  const SUSPICIOUS_SHRINK = prevCount > 20 && rawModels.length < prevCount * 0.5;
  const SUSPICIOUS = SUSPICIOUS_EMPTY || SUSPICIOUS_SHRINK;
  if (SUSPICIOUS) {
    const msg = SUSPICIOUS_EMPTY
      ? "Catalog returned no models while active OpenRouter routes exist. Treating the response as incomplete — refusing to mutate existing data."
      : `Catalog returned only ${rawModels.length} models, far below the previous run's ${prevCount}. Treating as a partial/truncated response — refusing to mutate existing data.`;
    report.status = "failed";
    report.warnings.push(msg);
    report.errorMessage = msg;
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: OPENROUTER_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        dryRun,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const normalized: NormalizedModel<OpenRouterModel>[] = [];
  for (const raw of rawModels) {
    try {
      if (!raw || !raw.id) {
        report.warnings.push("Skipped catalog entry with no id.");
        continue;
      }
      normalized.push(normalizeModel(raw));
    } catch (err) {
      report.errors.push(`Normalize failed for ${raw?.id ?? "?"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const freeModels = normalized.filter((n) => n.isFree);
  report.freeModels = freeModels.length;

  if (report.errors.length > 0 || report.warnings.length > 0) {
    report.status = "partial";
    const malformedMessage =
      "Catalog contained malformed entries; refusing to mutate existing catalog data or renew claim evidence.";
    report.errorMessage = malformedMessage;
    report.warnings.push(malformedMessage);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: OPENROUTER_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        dryRun: false,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: report.freeModels,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const normalizedByExternalId = new Map(normalized.map((n) => [n.raw.id, n]));
  const newFreeAvailIds = new Set(freeModels.map((n) => n.availability!.id));

  const db = getDb();
  const sourceId = dryRun ? null : sink.ensureSource();
  const currentActive = db
    .prepare("SELECT id FROM availability WHERE provider_id = ? AND data_origin = ? AND is_active = 1")
    .all(OPENROUTER_PROVIDER_ID, "live_collector")
    .flatMap((row) => typeof row.id === "string" ? [row.id] : []);
  for (const n of freeModels) {
    const m = n.model;
    const a = n.availability!;
    try {
      if (dryRun) {
        const existingModel = db.prepare("SELECT * FROM models WHERE id = ?").get(m.id);
        const existingAvail = db.prepare("SELECT * FROM availability WHERE id = ?").get(a.id);
        if (!existingModel) report.newModels.push(m.id);
        else {
          report.existingModels++;
          const modelChanged =
            String(existingModel.context_window ?? "") !== String(m.contextWindow ?? "") ||
            String(existingModel.name ?? "") !== String(m.name ?? "");
          if (modelChanged) report.changedModels.push({ id: m.id, fields: ["context_window/name"] });
        }
        if (!existingAvail) {
          report.newFreeRoutes.push(a.id);
        } else if (existingAvail.is_active !== 1) {
          report.reactivatedFreeRoutes.push(a.id);
        } else {
          const changed =
            existingAvail.status !== a.status ||
            existingAvail.access_type !== a.accessType ||
            String(existingAvail.input_price_per_million ?? "") !== String(a.inputPricePerMillion ?? "") ||
            String(existingAvail.output_price_per_million ?? "") !== String(a.outputPricePerMillion ?? "");
          if (changed) report.changedFreeRoutes.push({ id: a.id, fields: ["status/price"] });
        }
      } else {
        const mr = sink.upsertModelRow(m, {
          sourceUrl: OPENROUTER_SOURCE_URL,
          sourceNotes: "Changed in OpenRouter catalog during live collection.",
        });
        if (mr.added) {
          report.newModels.push(m.id);
          report.modelsAdded++;
        } else if (mr.changed) {
          report.changedModels.push({ id: m.id, fields: mr.changedFields });
          report.modelsChanged++;
        } else {
          report.existingModels++;
        }
        const ar = sink.upsertAvailabilityRow(
          a,
          sourceId!,
          getOpenRouterClaimEvidence(n.raw, n.free.pricingClass),
        );
        if (ar.added) {
          report.newFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.reactivated) {
          report.reactivatedFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.changed) {
          report.changedFreeRoutes.push({ id: a.id, fields: ["status/price/access"] });
          report.modelsChanged++;
        }
      }
    } catch (err) {
      report.errors.push(`Write failed for ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const currentId of currentActive) {
    if (newFreeAvailIds.has(currentId)) continue;
    const extId = externalIdFromAvailId(currentId);
    const stillListed = normalizedByExternalId.get(extId);
    if (dryRun) {
      report.removedFreeRoutes.push(currentId);
    } else {
      const reason = stillListed
        ? stillListed.free.pricingClass === "paid"
          ? "OpenRouter reports a positive published price; withheld from zero-cost free routes. This does not establish account billing or access."
          : "Current OpenRouter pricing evidence is incomplete or unsupported; withheld as unknown, not classified as paid or unavailable."
        : "The exact model ID is absent from the successful OpenRouter catalog response; inference availability is unknown.";
      const removed = stillListed
        ? sink.markOpenRouterNotFree(
            currentId,
            reason,
            sourceId!,
            getOpenRouterClaimEvidence(stillListed.raw, stillListed.free.pricingClass),
          )
        : sink.markOpenRouterUnlisted(
            currentId,
            reason,
            sourceId!,
            getOpenRouterUnlistedEvidence(extId),
          );
      if (removed) {
        report.removedFreeRoutes.push(currentId);
        report.freeRoutesRemoved++;
      }
    }
  }

  if (!dryRun && sourceId) {
    const exactModelIds = new Set([
      ...normalized.map((model) => model.raw.id),
      ...currentActive.map(externalIdFromAvailId),
    ]);
    const evidenceRecords = [...exactModelIds].map((exactModelId) => {
      const listedModel = normalizedByExternalId.get(exactModelId);
      return {
        availabilityId: `${PREFIX}${exactModelId}${SUFFIX}`,
        observations: listedModel
          ? getOpenRouterClaimEvidence(listedModel.raw, listedModel.free.pricingClass)
          : getOpenRouterUnlistedEvidence(exactModelId),
      };
    });
    sink.recordClaimEvidenceBatch(evidenceRecords, sourceId);
    setEvidenceExpectations(report, exactModelIds, ["catalog_listing", "pricing"]);
  }

  report.finishedAt = new Date().toISOString();
  if ((report.errors.length > 0 || report.warnings.length > 0) && report.status === "success") {
    report.status = "partial";
  }

  if (!dryRun) {
    sink.ensureProvider();
    sink.recordRun({
      id: uid("run"),
      collector: OPENROUTER_PROVIDER_ID,
      startedAt,
      finishedAt: report.finishedAt,
      status: report.status,
      dryRun: false,
      modelsDiscovered: report.modelsDiscovered,
      freeModels: report.freeModels,
      modelsAdded: report.modelsAdded,
      modelsChanged: report.modelsChanged,
      modelsRemoved: report.modelsRemoved,
      freeRoutesAdded: report.freeRoutesAdded,
      freeRoutesRemoved: report.freeRoutesRemoved,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errorMessage: report.errorMessage,
      summary: JSON.stringify(report, null, 2),
    });
  }

  return report;
}

const GEMINI_SUFFIX = `__${GEMINI_PROVIDER_ID}`;
function externalIdFromGeminiAvailId(aid: string): string {
  return aid.endsWith(GEMINI_SUFFIX) ? aid.slice(0, aid.length - GEMINI_SUFFIX.length) : aid;
}

/**
 * Run the Google Gemini / AI Studio collector end-to-end, using the exact same
 * failure-safety and idempotency guarantees as runOpenRouterCollector.
 *
 * The live `models.list` endpoint requires an API key. Without one, the bundled
 * official snapshot is available for read-only dry runs; a normal run fails
 * rather than persisting frozen data as current availability.
 */
export async function runGeminiCollector(opts: RunOptions = {}): Promise<CollectorRunReport> {
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  const dryRun = !!opts.dryRun;
  const sink = new DbCollectorSink(now);
  const collector = new GeminiCollector();

  const report: CollectorRunReport = {
    dryRun,
    status: "success",
    startedAt,
    finishedAt: startedAt,
    collector: GEMINI_PROVIDER_ID,
    modelsDiscovered: 0,
    freeModels: 0,
    newModels: [],
    existingModels: 0,
    changedModels: [],
    newFreeRoutes: [],
    changedFreeRoutes: [],
    reactivatedFreeRoutes: [],
    removedFreeRoutes: [],
    errors: [],
    warnings: [],
    errorMessage: null,
    modelsAdded: 0,
    modelsChanged: 0,
    modelsRemoved: 0,
    freeRoutesAdded: 0,
    freeRoutesRemoved: 0,
  };

  let rawModels: GeminiModel[];
  let apiKey: string | undefined;
  let apiCatalogIds = new Set<string>();
  try {
    apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
    if (apiKey) {
      const fetchOpts = {
        timeoutMs: opts.timeoutMs ?? 15_000,
        maxRetries: opts.maxRetries ?? 3,
        fetchImpl: opts.fetchImpl,
        signal: opts.signal,
        apiKey,
      };
      rawModels = await collector.fetchCatalog(fetchOpts);
    } else {
      report.warnings.push(
        "No GEMINI_API_KEY set — bundled official snapshot is available for dry runs only."
      );
      rawModels = GEMINI_CATALOG_SNAPSHOT;
    }
  } catch (err) {
    report.status = "failed";
    report.errorMessage = err instanceof Error ? err.message : String(err);
    report.errors.push(report.errorMessage);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: GEMINI_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: 0,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  report.modelsDiscovered = rawModels.length;
  apiCatalogIds = new Set(
    rawModels
      .map((model) => model.name.replace(/^models\//, ""))
      .filter(Boolean),
  );

  const prevRun = getDb()
    .prepare(
      "SELECT models_discovered FROM collector_runs WHERE collector = ? AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1"
    )
    .get(GEMINI_PROVIDER_ID);
  const prevCount = prevRun ? Number(prevRun.models_discovered) : 0;
  const SUSPICIOUS = prevCount > 20 && rawModels.length < prevCount * 0.5;
  if (SUSPICIOUS) {
    const msg = `Catalog returned only ${rawModels.length} models, far below the previous run's ${prevCount}. Treating as a partial/truncated response — refusing to mutate existing data.`;
    report.status = "failed";
    report.warnings.push(msg);
    report.errorMessage = msg;
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: GEMINI_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        dryRun,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const isFrozen = !apiKey;
  if (isFrozen && !dryRun) {
    return rejectSnapshotWrite(
      sink,
      report,
      "Live Gemini discovery is unavailable; refusing to persist the bundled frozen snapshot as current availability.",
    );
  }

  let officialEvidence: ReturnType<typeof buildGeminiOfficialEvidence> | null = null;
  if (!isFrozen) {
    try {
      const documents = await collector.fetchOfficialDocuments({
        timeoutMs: opts.timeoutMs ?? 15_000,
        maxRetries: opts.maxRetries ?? 3,
        fetchImpl: opts.officialDocsFetchImpl ?? opts.fetchImpl,
        signal: opts.signal,
      });
      if (documents.sourceErrors.length > 0) {
        report.status = "partial";
        report.warnings.push(
          `Some official Gemini sources could not be fetched: ${documents.sourceErrors.join("; ")}. Claims from those sources are retained without extending their observation or expiry.`,
        );
      }
      officialEvidence = buildGeminiOfficialEvidence({
        modelIds: GEMINI_EVIDENCE_MODEL_IDS,
        apiCatalogIds,
        modelsMarkdown: documents.modelsMarkdown,
        pricingMarkdown: documents.pricingMarkdown,
        deprecationsMarkdown: documents.deprecationsMarkdown,
        now,
      });
      if (officialEvidence.unconfirmedModelIds.length > 0) {
        report.status = "partial";
        report.warnings.push(
          `Free-tier pricing or lifecycle remains unknown for ${officialEvidence.unconfirmedModelIds.length} exact route ID(s): ${officialEvidence.unconfirmedModelIds.join(", ")}. Unconfirmed free routes will be withheld as unknown, not marked unavailable.`,
        );
      }
      if (officialEvidence.incompleteModelIds.length > 0) {
        report.status = "partial";
        report.warnings.push(
          `Official Gemini claims could not be evaluated for ${officialEvidence.incompleteModelIds.length} exact route ID(s): ${officialEvidence.incompleteModelIds.join(", ")}. Their prior observations and expiries are retained.`,
        );
      }
    } catch (err) {
      report.status = "failed";
      report.errorMessage = `Official Gemini evidence refresh failed: ${err instanceof Error ? err.message : String(err)}`;
      report.errors.push(report.errorMessage);
      report.finishedAt = new Date().toISOString();
      if (!dryRun) {
        sink.recordRun({
          id: uid("run"),
          collector: GEMINI_PROVIDER_ID,
          startedAt,
          finishedAt: report.finishedAt,
          status: "failed",
          dryRun: false,
          modelsDiscovered: report.modelsDiscovered,
          freeModels: 0,
          modelsAdded: 0,
          modelsChanged: 0,
          modelsRemoved: 0,
          freeRoutesAdded: 0,
          freeRoutesRemoved: 0,
          errorCount: report.errors.length,
          warningCount: report.warnings.length,
          errorMessage: report.errorMessage,
          summary: JSON.stringify(report, null, 2),
        });
      }
      return report;
    }
  }

  const routeModels = [...rawModels];
  const syntheticModelIds = new Set<string>();
  if (officialEvidence) {
    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      if (!apiCatalogIds.has(modelId)) {
        // Keep all configured exact IDs in the evidence pass. The route gate
        // below decides whether pricing plus lifecycle/catalog evidence is
        // enough to present it as a current free route.
        routeModels.push({
          name: `models/${modelId}`,
          displayName: modelId,
          supportedGenerationMethods: ["generateContent"],
        });
        syntheticModelIds.add(modelId);
      }
    }
  }

  const normalized: NormalizedModel<GeminiModel>[] = [];
  for (const raw of routeModels) {
    try {
      if (!raw || !raw.name) {
        report.warnings.push("Skipped catalog entry with no name.");
        continue;
      }
      const modelId = raw.name.replace(/^models\//, "");
      const evidence = officialEvidence?.evidenceByModelId.get(modelId);
      const normalizedModel = normalizeGeminiModel(
        raw,
        GEMINI_PROVIDER_ID,
        isFrozen ? "frozen" : "live",
        evidence?.pricing,
      );

      if (evidence) {
        const canConfirmServing =
          apiCatalogIds.has(modelId) ||
          (evidence.evaluatedClaims.lifecycle && isGeminiLifecycleServed(evidence.lifecycle));
        if (
          (evidence.evaluatedClaims.lifecycle &&
            isGeminiLifecycleExplicitlyShutdown(evidence.lifecycle)) ||
          (normalizedModel.isFree && !canConfirmServing)
        ) {
          normalizedModel.isFree = false;
          normalizedModel.availability = null;
          normalizedModel.free = {
            isFree: false,
            pricingClass: "unknown",
            accessType: "direct_api",
            reason: evidence.evaluatedClaims.lifecycle &&
              isGeminiLifecycleExplicitlyShutdown(evidence.lifecycle)
              ? "Google explicitly documents this exact model ID as shut down."
              : "Published pricing does not establish that this exact ID is currently served; catalog absence alone is not treated as unavailability.",
          };
        } else if (
          evidence.evaluatedClaims.lifecycle &&
          evidence.lifecycle.status === "current_restricted" &&
          normalizedModel.availability
        ) {
          normalizedModel.availability.status = "limited";
          normalizedModel.availability.free.reason +=
            " Google documents access as limited to users with prior model usage; project-specific eligibility remains unknown.";
        }
      }
      normalized.push(normalizedModel);
    } catch (err) {
      report.errors.push(`Normalize failed for ${raw?.name ?? "?"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const freeModels = normalized.filter((n) => n.isFree);
  report.freeModels = freeModels.length;

  const newFreeAvailIds = new Set(freeModels.map((n) => n.availability!.id));

  const db = getDb();
  const currentActive = db
    .prepare(
      `SELECT id FROM availability
        WHERE provider_id = ? AND is_active = 1
          AND (data_origin = 'live_collector' OR model_id IN (${GEMINI_EVIDENCE_MODEL_IDS.map(() => "?").join(",")}))`,
    )
    .all(GEMINI_PROVIDER_ID, ...GEMINI_EVIDENCE_MODEL_IDS)
    .flatMap((row) => typeof row.id === "string" ? [row.id] : []);

  // Gemini sources are created up-front so every imported route links to both
  // exact-ID observations and the official lifecycle/pricing documentation.
  const geminiSources = !dryRun ? sink.ensureGeminiSources() : GEMINI_SOURCE_IDS;
  const pricingSrc = geminiSources.pricing;
  const linkedGeminiSources = Object.values(geminiSources);

  if (!dryRun && officialEvidence) {
    for (const n of normalized) {
      if (!GEMINI_EVIDENCE_MODEL_IDS.includes(n.model.id as (typeof GEMINI_EVIDENCE_MODEL_IDS)[number]) || n.isFree) {
        continue;
      }
      const existingModel = syntheticModelIds.has(n.model.id)
        ? db.prepare("SELECT id FROM models WHERE id = ?").get(n.model.id)
        : null;
      if (existingModel) continue;
      const modelWrite = sink.upsertModelRow(n.model, {
        sourceUrl: GEMINI_SOURCE_CATALOG_URL,
        sourceNotes: syntheticModelIds.has(n.model.id)
          ? "Exact Gemini model ID retained for current lifecycle and pricing evidence; project catalog listing is recorded separately."
          : "Changed in Gemini catalog during live collection.",
      });
      if (modelWrite.added) {
        report.newModels.push(n.model.id);
        report.modelsAdded++;
      } else if (modelWrite.changed) {
        report.changedModels.push({ id: n.model.id, fields: modelWrite.changedFields });
        report.modelsChanged++;
      } else {
        report.existingModels++;
      }
    }
  }

  for (const n of freeModels) {
    const m = n.model;
    const a = n.availability!;
    const evidence = officialEvidence?.evidenceByModelId.get(m.id);
    const claimObservations = evidence
      ? collector.getClaimEvidence(m.id, apiCatalogIds, evidence, geminiSources)
      : [];
    try {
      if (dryRun) {
        const existingModel = db.prepare("SELECT * FROM models WHERE id = ?").get(m.id);
        const existingAvail = db.prepare("SELECT * FROM availability WHERE id = ?").get(a.id);
        if (!existingModel) report.newModels.push(m.id);
        else {
          report.existingModels++;
          const modelChanged =
            String(existingModel.context_window ?? "") !== String(m.contextWindow ?? "") ||
            String(existingModel.name ?? "") !== String(m.name ?? "");
          if (modelChanged) report.changedModels.push({ id: m.id, fields: ["context_window/name"] });
        }
        if (!existingAvail) {
          report.newFreeRoutes.push(a.id);
        } else if (existingAvail.is_active !== 1) {
          report.reactivatedFreeRoutes.push(a.id);
        } else {
          const changed =
            existingAvail.status !== a.status ||
            existingAvail.access_type !== a.accessType ||
            String(existingAvail.input_price_per_million ?? "") !== String(a.inputPricePerMillion ?? "") ||
            String(existingAvail.output_price_per_million ?? "") !== String(a.outputPricePerMillion ?? "") ||
            String(existingAvail.rate_limit_tpm ?? "") !== String(a.rateLimitTpm ?? "") ||
            !databaseBooleanMatches(existingAvail.requires_payment_method, a.requiresPaymentMethod ?? false);
          if (changed) report.changedFreeRoutes.push({ id: a.id, fields: ["status/price/access/limits"] });
        }
      } else {
        const existingModel = syntheticModelIds.has(m.id)
          ? db.prepare("SELECT id FROM models WHERE id = ?").get(m.id)
          : null;
        const mr = existingModel
          ? { added: false, changed: false, changedFields: [] as string[] }
          : sink.upsertModelRow(m, {
              sourceUrl: GEMINI_SOURCE_CATALOG_URL,
              sourceNotes: syntheticModelIds.has(m.id)
                ? "Google documents this exact API alias/model ID as served; project catalog listing is recorded separately."
                : "Changed in Gemini catalog during live collection.",
            });
        if (mr.added) {
          report.newModels.push(m.id);
          report.modelsAdded++;
        } else if (mr.changed) {
          report.changedModels.push({ id: m.id, fields: mr.changedFields });
          report.modelsChanged++;
        } else {
          report.existingModels++;
        }
        const ar = sink.upsertAvailabilityRow(a, pricingSrc, claimObservations);
        if (ar.added) {
          report.newFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.reactivated) {
          report.reactivatedFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.changed) {
          report.changedFreeRoutes.push({ id: a.id, fields: ["status/price/access/limits"] });
          report.modelsChanged++;
        }
        sink.linkSources(a.id, linkedGeminiSources);
      }
    } catch (err) {
      report.errors.push(`Write failed for ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const currentId of currentActive) {
    if (newFreeAvailIds.has(currentId)) continue;
    const extId = externalIdFromGeminiAvailId(currentId);
    const evidence = officialEvidence?.evidenceByModelId.get(extId);
    const claimObservations = evidence
      ? collector.getClaimEvidence(extId, apiCatalogIds, evidence, geminiSources)
      : [];
    if (dryRun) {
      report.removedFreeRoutes.push(currentId);
    } else {
      const routeStillServed =
        apiCatalogIds.has(extId) ||
        (!!evidence && evidence.evaluatedClaims.lifecycle && isGeminiLifecycleServed(evidence.lifecycle));
      const isShutdown = !!evidence &&
        evidence.evaluatedClaims.lifecycle &&
        isGeminiLifecycleExplicitlyShutdown(evidence.lifecycle);
      if (
        evidence &&
        !isShutdown &&
        (!evidence.evaluatedClaims.pricing ||
          (!evidence.evaluatedClaims.lifecycle &&
            evidence.pricing.status === "free" &&
            !apiCatalogIds.has(extId)))
      ) {
        // A failed or structurally incomplete source does not turn its last
        // observation into a negative one. The final evidence pass below
        // refreshes only independently evaluated claims.
        continue;
      }
      const reason = isShutdown
        ? "Google explicitly documents this exact model ID as shut down."
        : evidence && evidence.pricing.status !== "free"
          ? evidence.pricing.status === "paid"
            ? "Published pricing no longer establishes free-tier access for this exact ID; it may remain available as a paid route."
            : "Published pricing for this exact ID is unknown or incomplete; withheld as unknown, not classified as paid or unavailable."
          : evidence && !routeStillServed
            ? "Google's current docs do not establish that this exact ID is still served. Catalog absence alone is not treated as unavailability."
            : "Model no longer present in the Gemini live catalog; inference availability is unknown.";
      const removed = isShutdown
        ? sink.markRemoved(currentId, reason, GEMINI_SOURCE_DEPRECATIONS_URL, {
            status: "unavailable",
            sourceId: geminiSources.deprecations,
            claimObservations,
            linkedSourceIds: linkedGeminiSources,
          })
        : evidence
          ? sink.markGeminiNotFree(
              currentId,
              reason,
              pricingSrc,
              claimObservations,
              evidence.pricing.status === "free"
                ? GEMINI_SOURCE_DEPRECATIONS_URL
                : GEMINI_SOURCE_PRICING_URL,
              linkedGeminiSources,
            )
          : sink.markRemoved(currentId, reason, GEMINI_SOURCE_CATALOG_URL);
      if (removed) {
        report.removedFreeRoutes.push(currentId);
        report.freeRoutesRemoved++;
      }
    }
  }

  if (!dryRun && officialEvidence) {
    setEvidenceExpectations(
      report,
      GEMINI_EVIDENCE_MODEL_IDS,
      ["catalog_listing", "pricing", "lifecycle"],
    );
    for (const modelId of GEMINI_EVIDENCE_MODEL_IDS) {
      const evidence = officialEvidence.evidenceByModelId.get(modelId);
      if (!evidence) continue;
      const reason = evidence.evaluatedClaims.lifecycle && evidence.lifecycle.status === "shutdown"
        ? "Google explicitly documents this exact model ID as shut down."
        : evidence.pricing.status === "free"
          ? "Published Free tier pricing is recorded separately from project eligibility and route availability."
          : "Free-tier pricing or current serving status is not confirmed for this exact model ID.";
      sink.ensureGeminiEvidenceRoute(
        modelId,
        pricingSrc,
        collector.getClaimEvidence(modelId, apiCatalogIds, evidence, geminiSources),
        reason,
        linkedGeminiSources,
      );
    }
  }

  report.finishedAt = new Date().toISOString();
  if (report.errors.length > 0 && report.status === "success") report.status = "partial";

  if (!dryRun) {
    sink.ensureGeminiProvider();
    sink.recordRun({
      id: uid("run"),
      collector: GEMINI_PROVIDER_ID,
      startedAt,
      finishedAt: report.finishedAt,
      status: report.status,
      dryRun: false,
      modelsDiscovered: report.modelsDiscovered,
      freeModels: report.freeModels,
      modelsAdded: report.modelsAdded,
      modelsChanged: report.modelsChanged,
      modelsRemoved: report.modelsRemoved,
      freeRoutesAdded: report.freeRoutesAdded,
      freeRoutesRemoved: report.freeRoutesRemoved,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errorMessage: report.errorMessage,
      summary: JSON.stringify(report, null, 2),
    });
  }

  return report;
}

const GROQ_SUFFIX = `__${GROQ_PROVIDER_ID}`;
function externalIdFromGroqAvailId(aid: string): string {
  return aid.endsWith(GROQ_SUFFIX) ? aid.slice(0, aid.length - GROQ_SUFFIX.length) : aid;
}

/**
 * Run the Groq collector end-to-end, using the same failure-safety and
 * idempotency guarantees as the OpenRouter / Gemini runners.
 *
 * Groq's live `/v1/models` endpoint requires an API key. The bundled
 * GROQ_CATALOG_SNAPSHOT is available for read-only dry runs only; a normal run
 * requires live discovery and must not refresh active routes from a snapshot.
 */
export async function runGroqCollector(opts: RunOptions = {}): Promise<CollectorRunReport> {
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  const dryRun = !!opts.dryRun;
  const sink = new DbCollectorSink(now);
  const collector = new GroqCollector();

  const report: CollectorRunReport = {
    dryRun,
    status: "success",
    startedAt,
    finishedAt: startedAt,
    collector: GROQ_PROVIDER_ID,
    modelsDiscovered: 0,
    freeModels: 0,
    newModels: [],
    existingModels: 0,
    changedModels: [],
    newFreeRoutes: [],
    changedFreeRoutes: [],
    reactivatedFreeRoutes: [],
    removedFreeRoutes: [],
    errors: [],
    warnings: [],
    errorMessage: null,
    modelsAdded: 0,
    modelsChanged: 0,
    modelsRemoved: 0,
    freeRoutesAdded: 0,
    freeRoutesRemoved: 0,
  };

  let rawModels: GroqModel[];
  const apiKey = opts.apiKey ?? process.env.GROQ_API_KEY;
  try {
    if (apiKey) {
      const prepared = await collector.prepareLive(apiKey, opts.fetchImpl as typeof fetch);
      if (prepared.status === "ok") {
        report.warnings.push(
          "Live Groq discovery via /v1/models (catalog) + parsed official Free Plan rate-limits."
        );
        rawModels = collector.getCatalogModels();
      } else {
        report.warnings.push(
          `Live Groq discovery failed (${prepared.error ?? "unknown"}) — bundled snapshot is available for dry runs only.`
        );
        if (!dryRun) {
          return rejectSnapshotWrite(
            sink,
            report,
            "Live Groq discovery failed; refusing to persist the bundled frozen snapshot as current availability.",
          );
        }
        rawModels = GROQ_CATALOG_SNAPSHOT;
      }
    } else {
      report.warnings.push(
        "No GROQ_API_KEY set — bundled official snapshot is available for dry runs only."
      );
      if (!dryRun) {
        return rejectSnapshotWrite(
          sink,
          report,
          "No GROQ_API_KEY set; refusing to persist the bundled frozen snapshot as current availability.",
        );
      }
      rawModels = GROQ_CATALOG_SNAPSHOT;
    }
  } catch (err) {
    report.status = "failed";
    report.errorMessage = err instanceof Error ? err.message : String(err);
    report.errors.push(report.errorMessage);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: GROQ_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: 0,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  report.modelsDiscovered = rawModels.length;

  const prevRun = getDb()
    .prepare(
      "SELECT models_discovered FROM collector_runs WHERE collector = ? AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1"
    )
    .get(GROQ_PROVIDER_ID);
  const prevCount = prevRun ? Number(prevRun.models_discovered) : 0;
  const SUSPICIOUS = prevCount > 20 && rawModels.length < prevCount * 0.5;
  if (SUSPICIOUS) {
    const msg = `Catalog returned only ${rawModels.length} models, far below the previous run's ${prevCount}. Treating as a partial/truncated response — refusing to mutate existing data.`;
    report.status = "failed";
    report.warnings.push(msg);
    report.errorMessage = msg;
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: GROQ_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        dryRun,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const normalized: NormalizedModel<GroqModel>[] = [];
  for (const raw of rawModels) {
    try {
      if (!raw || !raw.name) {
        report.warnings.push("Skipped catalog entry with no name.");
        continue;
      }
      normalized.push(collector.normalizeRecord(raw));
    } catch (err) {
      report.errors.push(`Normalize failed for ${raw?.name ?? "?"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (report.errors.length > 0) {
    const message = "Groq catalog normalization was incomplete; refusing to mutate existing provider data.";
    report.status = "failed";
    report.errorMessage = message;
    report.warnings.push(message);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: GROQ_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        dryRun: false,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const freeModels = normalized.filter((n) => n.isFree);
  report.freeModels = freeModels.length;

  const catalogExternalIds = new Set(normalized.map((n) => n.model.id));
  const newFreeAvailIds = new Set(freeModels.map((n) => n.availability!.id));

  const db = getDb();
  const currentActive = db
    .prepare(
      "SELECT id FROM availability WHERE provider_id = ? AND data_origin IN ('live_collector', 'production') AND is_active = 1",
    )
    .all(GROQ_PROVIDER_ID)
    .flatMap((row) => typeof row.id === "string" ? [row.id] : []);

  // Groq sources are created up-front so every imported route links to the
  // models docs, exact-ID catalog API, pricing, and Free Plan rate limits.
  const [modelsSrc, pricingSrc, rateSrc, catalogApiSrc] = !dryRun
    ? sink.ensureGroqSources()
    : [GROQ_SOURCE_MODELS_ID, GROQ_SOURCE_PRICING_ID, GROQ_SOURCE_RATELIMITS_ID, GROQ_SOURCE_CATALOG_API_ID];

  for (const n of freeModels) {
    const m = n.model;
    const a = n.availability!;
    try {
      if (dryRun) {
        const existingModel = db.prepare("SELECT * FROM models WHERE id = ?").get(m.id);
        const existingAvail = db.prepare("SELECT * FROM availability WHERE id = ?").get(a.id);
        if (!existingModel) report.newModels.push(m.id);
        else {
          report.existingModels++;
          const modelChanged =
            String(existingModel.context_window ?? "") !== String(m.contextWindow ?? "") ||
            String(existingModel.name ?? "") !== String(m.name ?? "");
          if (modelChanged) report.changedModels.push({ id: m.id, fields: ["context_window/name"] });
        }
        if (!existingAvail) {
          report.newFreeRoutes.push(a.id);
        } else if (existingAvail.is_active !== 1) {
          report.reactivatedFreeRoutes.push(a.id);
        } else {
          const changed =
            existingAvail.status !== a.status ||
            existingAvail.access_type !== a.accessType ||
            String(existingAvail.input_price_per_million ?? "") !== String(a.inputPricePerMillion ?? "") ||
            String(existingAvail.output_price_per_million ?? "") !== String(a.outputPricePerMillion ?? "") ||
            String(existingAvail.rate_limit_rpm ?? "") !== String(a.rateLimitRpm ?? "") ||
            String(existingAvail.rate_limit_tpm ?? "") !== String(a.rateLimitTpm ?? "") ||
            String(existingAvail.daily_limit ?? "") !== String(a.dailyLimit ?? "") ||
            !databaseBooleanMatches(existingAvail.requires_payment_method, a.requiresPaymentMethod ?? false);
          if (changed) report.changedFreeRoutes.push({ id: a.id, fields: ["status/price/access/limits"] });
        }
      } else {
        const mr = sink.upsertModelRow(m, {
          sourceUrl: GROQ_SOURCE_MODELS_URL,
          sourceNotes: "Changed in Groq catalog during live collection.",
        });
        if (mr.added) {
          report.newModels.push(m.id);
          report.modelsAdded++;
        } else if (mr.changed) {
          report.changedModels.push({ id: m.id, fields: mr.changedFields });
          report.modelsChanged++;
        } else {
          report.existingModels++;
        }
        const ar = sink.upsertAvailabilityRow(a, rateSrc, collector.getClaimEvidence(m.id));
        if (ar.added) {
          report.newFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.reactivated) {
          report.reactivatedFreeRoutes.push(a.id);
          report.freeRoutesAdded++;
        } else if (ar.changed) {
          report.changedFreeRoutes.push({ id: a.id, fields: ["status/price/access/limits"] });
          report.modelsChanged++;
        }
        sink.linkSources(a.id, [modelsSrc, pricingSrc, rateSrc, catalogApiSrc]);
      }
    } catch (err) {
      report.errors.push(`Write failed for ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const currentId of currentActive) {
    if (newFreeAvailIds.has(currentId)) continue;
    const extId = externalIdFromGroqAvailId(currentId);
    const stillInActiveCatalog = catalogExternalIds.has(extId);
    const reason = stillInActiveCatalog
      ? "The exact model ID remains in Groq's active catalog but is absent from the fully parsed Free Plan table. It is withheld from the free-route set as unknown, not classified as paid or unavailable."
      : "The exact model ID is absent from Groq's active catalog. Inference availability and Free Plan access are unknown; this does not establish that the model is paid or that inference fails.";
    if (dryRun) {
      report.removedFreeRoutes.push(currentId);
    } else {
      const removed = sink.markGroqNotFree(
        currentId,
        reason,
        rateSrc,
        collector.getClaimEvidence(extId),
        stillInActiveCatalog ? GROQ_SOURCE_RATELIMITS_URL : GROQ_CATALOG_API_URL,
      );
      if (removed) {
        report.removedFreeRoutes.push(currentId);
        report.freeRoutesRemoved++;
      }
    }
  }

  if (!dryRun) {
    const exactModelIds = new Set([
      ...rawModels.map((model) => model.name.replace(/^models\//, "")),
      ...collector.getFreePlanEntries().map((entry) => entry.id),
      ...currentActive.map(externalIdFromGroqAvailId),
    ]);
    const evidenceRecords = [...exactModelIds].map((exactModelId) => ({
      availabilityId: `${exactModelId}__${GROQ_PROVIDER_ID}`,
      observations: collector.getClaimEvidence(exactModelId),
    }));
    sink.recordClaimEvidenceBatch(evidenceRecords, rateSrc);
    setEvidenceExpectations(report, exactModelIds, ["catalog_listing", "free_plan_inclusion"]);
  }

  report.finishedAt = new Date().toISOString();
  if (report.errors.length > 0 && report.status === "success") report.status = "partial";

  if (!dryRun) {
    sink.ensureGroqProvider();
    sink.recordRun({
      id: uid("run"),
      collector: GROQ_PROVIDER_ID,
      startedAt,
      finishedAt: report.finishedAt,
      status: report.status,
      dryRun: false,
      modelsDiscovered: report.modelsDiscovered,
      freeModels: report.freeModels,
      modelsAdded: report.modelsAdded,
      modelsChanged: report.modelsChanged,
      modelsRemoved: report.modelsRemoved,
      freeRoutesAdded: report.freeRoutesAdded,
      freeRoutesRemoved: report.freeRoutesRemoved,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errorMessage: report.errorMessage,
      summary: JSON.stringify(report, null, 2),
    });
  }

  return report;
}

const SAMBANOVA_SUFFIX = `__${SAMBANOVA_PROVIDER_ID}`;
function externalIdFromSambaNovaAvailId(availabilityId: string): string {
  return availabilityId.endsWith(SAMBANOVA_SUFFIX)
    ? availabilityId.slice(0, -SAMBANOVA_SUFFIX.length)
    : availabilityId;
}

/**
 * Run the SambaNova collector. Free eligibility and quotas are fetched from the
 * official Free Tier table and intersected with the authenticated model catalog.
 * Without a key, the bundled official-doc snapshot is available only for a
 * read-only dry run; normal collection fails without writing it to availability.
 * A live-source failure records a failed run and leaves model/route data intact.
 */
export async function runSambaNovaCollector(opts: RunOptions = {}): Promise<CollectorRunReport> {
  const now = opts.now ?? new Date();
  const startedAt = now.toISOString();
  const dryRun = !!opts.dryRun;
  const sink = new DbCollectorSink(now);
  const collector = new SambaNovaCollector();

  const report: CollectorRunReport = {
    dryRun,
    status: "success",
    startedAt,
    finishedAt: startedAt,
    collector: SAMBANOVA_PROVIDER_ID,
    modelsDiscovered: 0,
    freeModels: 0,
    newModels: [],
    existingModels: 0,
    changedModels: [],
    newFreeRoutes: [],
    changedFreeRoutes: [],
    reactivatedFreeRoutes: [],
    removedFreeRoutes: [],
    errors: [],
    warnings: [],
    errorMessage: null,
    modelsAdded: 0,
    modelsChanged: 0,
    modelsRemoved: 0,
    freeRoutesAdded: 0,
    freeRoutesRemoved: 0,
  };

  let rawModels: SambaNovaModel[];
  const apiKey = opts.apiKey ?? process.env.SAMBANOVA_API_KEY;
  try {
    if (apiKey) {
      await collector.prepareLive(apiKey, {
        timeoutMs: opts.timeoutMs ?? 15_000,
        maxRetries: opts.maxRetries ?? 3,
        fetchImpl: opts.fetchImpl,
        signal: opts.signal,
      });
      report.warnings.push(
        "Live discovery used an account-scoped authenticated catalog plus public model and Free Tier documents. " +
          "Catalog membership does not establish account tier, linked-payment status, actual quota, per-token pricing, or successful inference.",
      );
      rawModels = collector.getCatalogModels();
    } else {
      report.warnings.push(
        `No SAMBANOVA_API_KEY set — bundled official snapshot from ${SAMBANOVA_SNAPSHOT_DATE} is available for dry runs only.`,
      );
      if (!dryRun) {
        return rejectSnapshotWrite(
          sink,
          report,
          "No SAMBANOVA_API_KEY set; refusing to persist the bundled frozen snapshot as current availability.",
        );
      }
      rawModels = SAMBANOVA_CATALOG_SNAPSHOT;
    }
  } catch (error) {
    report.status = "failed";
    report.errorMessage = error instanceof Error ? error.message : String(error);
    report.errors.push(report.errorMessage);
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: SAMBANOVA_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: 0,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  report.modelsDiscovered = rawModels.length;
  const previousRun = getDb()
    .prepare(
      "SELECT models_discovered FROM collector_runs WHERE collector = ? AND status IN ('success','partial') ORDER BY started_at DESC LIMIT 1",
    )
    .get(SAMBANOVA_PROVIDER_ID);
  const previousCount = previousRun ? Number(previousRun.models_discovered) : 0;
  if (previousCount > 2 && rawModels.length < previousCount * 0.5) {
    const message =
      `Catalog returned only ${rawModels.length} models, far below the previous run's ${previousCount}. ` +
      "Treating it as partial/truncated and refusing to mutate existing data.";
    report.status = "failed";
    report.warnings.push(message);
    report.errorMessage = message;
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: SAMBANOVA_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const normalized: NormalizedModel<SambaNovaModel>[] = [];
  for (const raw of rawModels) {
    try {
      normalized.push(collector.normalizeRecord(raw));
    } catch (error) {
      report.errors.push(
        `Normalize failed for ${raw?.id ?? "?"}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const freeModels = normalized.filter((model) => model.isFree);
  report.freeModels = freeModels.length;
  if (freeModels.length === 0) {
    const message = "The current catalog and Free Tier table have no models in common; refusing to remove existing routes.";
    report.status = "failed";
    report.warnings.push(message);
    report.errorMessage = message;
    report.finishedAt = new Date().toISOString();
    if (!dryRun) {
      sink.recordRun({
        id: uid("run"),
        collector: SAMBANOVA_PROVIDER_ID,
        startedAt,
        finishedAt: report.finishedAt,
        status: "failed",
        dryRun,
        modelsDiscovered: report.modelsDiscovered,
        freeModels: 0,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
        errorMessage: report.errorMessage,
        summary: JSON.stringify(report, null, 2),
      });
    }
    return report;
  }

  const catalogExternalIds = new Set(normalized.map((model) => model.model.id));
  const newFreeAvailabilityIds = new Set(freeModels.map((model) => model.availability!.id));
  const db = getDb();
  const activeRows = db
    .prepare("SELECT id FROM availability WHERE provider_id = ? AND data_origin = ? AND is_active = 1")
    .all(SAMBANOVA_PROVIDER_ID, "live_collector");
  const currentActiveIds = activeRows.flatMap((row) =>
    typeof row.id === "string" ? [row.id] : [],
  );

  const [modelsSource, apiSource, rateLimitsSource] = !dryRun
    ? sink.ensureSambaNovaSources()
    : [SAMBANOVA_SOURCE_MODELS_ID, SAMBANOVA_SOURCE_API_ID, SAMBANOVA_SOURCE_RATELIMITS_ID];
  const modelsDocument = collector.getModelsDocument();

  for (const normalizedModel of freeModels) {
    const model = normalizedModel.model;
    const availability = normalizedModel.availability!;
    try {
      if (dryRun) {
        const existingModel = db.prepare("SELECT * FROM models WHERE id = ?").get(model.id);
        const existingAvailability = db.prepare("SELECT * FROM availability WHERE id = ?").get(availability.id);
        if (!existingModel) {
          report.newModels.push(model.id);
        } else {
          report.existingModels++;
          const changed =
            String(existingModel.name ?? "") !== String(model.name ?? "") ||
            String(existingModel.context_window ?? "") !== String(model.contextWindow ?? "") ||
            String(existingModel.max_output_tokens ?? "") !== String(model.maxOutputTokens ?? "") ||
            String(existingModel.input_modalities ?? "") !== JSON.stringify(model.inputModalities);
          if (changed) report.changedModels.push({ id: model.id, fields: ["model metadata"] });
        }

        if (!existingAvailability) {
          report.newFreeRoutes.push(availability.id);
        } else if (existingAvailability.is_active !== 1) {
          report.reactivatedFreeRoutes.push(availability.id);
        } else {
          const changed =
            existingAvailability.access_type !== availability.accessType ||
            String(existingAvailability.free_quota_value ?? "") !== String(availability.freeQuotaValue ?? "") ||
            String(existingAvailability.free_quota_unit ?? "") !== String(availability.freeQuotaUnit ?? "") ||
            String(existingAvailability.free_quota_period ?? "") !== String(availability.freeQuotaPeriod ?? "") ||
            String(existingAvailability.rate_limit_rpm ?? "") !== String(availability.rateLimitRpm ?? "") ||
            String(existingAvailability.daily_limit ?? "") !== String(availability.dailyLimit ?? "") ||
            !databaseBooleanMatches(existingAvailability.requires_payment_method, availability.requiresPaymentMethod ?? false);
          if (changed) report.changedFreeRoutes.push({ id: availability.id, fields: ["access/quotas"] });
        }
      } else {
        const modelResult = sink.upsertModelRow(model, {
          sourceUrl: SAMBANOVA_MODELS_DOC_URL,
          sourceNotes: "Model metadata refreshed from SambaNova's authenticated catalog and official model documentation.",
        });
        if (modelResult.added) {
          report.newModels.push(model.id);
          report.modelsAdded++;
        } else if (modelResult.changed) {
          report.changedModels.push({ id: model.id, fields: modelResult.changedFields });
          report.modelsChanged++;
        } else {
          report.existingModels++;
        }

        const claimObservations = modelsDocument
          ? getSambaNovaClaimEvidence(
              model.id,
              rawModels,
              collector.getFreeTierEntries(),
              modelsDocument,
            )
          : [];
        const availabilityResult = sink.upsertAvailabilityRow(
          availability,
          rateLimitsSource,
          claimObservations,
        );
        if (availabilityResult.added) {
          report.newFreeRoutes.push(availability.id);
          report.freeRoutesAdded++;
        } else if (availabilityResult.reactivated) {
          report.reactivatedFreeRoutes.push(availability.id);
          report.freeRoutesAdded++;
        } else if (availabilityResult.changed) {
          report.changedFreeRoutes.push({ id: availability.id, fields: ["access/quotas"] });
          report.modelsChanged++;
        }
        sink.linkSources(availability.id, [modelsSource, apiSource, rateLimitsSource]);
      }
    } catch (error) {
      report.errors.push(
        `Write failed for ${model.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  for (const availabilityId of currentActiveIds) {
    if (newFreeAvailabilityIds.has(availabilityId)) continue;
    const externalId = externalIdFromSambaNovaAvailId(availabilityId);
    const isStillInCatalog = catalogExternalIds.has(externalId);
    const reason = isStillInCatalog
      ? "Model remains in SambaNova's catalog but is no longer listed in the official Free Tier table; it is not classified as paid."
      : "Model is no longer present in the authenticated SambaNova catalog for the configured Free Tier account.";
    if (dryRun) {
      report.removedFreeRoutes.push(availabilityId);
    } else {
      const removed = sink.markRemoved(
        availabilityId,
        reason,
        isStillInCatalog ? SAMBANOVA_RATE_LIMITS_URL : SAMBANOVA_MODELS_DOC_URL,
      );
      if (removed) {
        report.removedFreeRoutes.push(availabilityId);
        report.freeRoutesRemoved++;
      }
    }
  }

  if (!dryRun && modelsDocument) {
    const freeTierEntries = collector.getFreeTierEntries();
    const exactModelIds = new Set([
      ...rawModels.map((model) => model.id),
      ...freeTierEntries.map((entry) => entry.id),
      ...currentActiveIds.map(externalIdFromSambaNovaAvailId),
    ]);
    const evidenceRecords = [...exactModelIds].map((exactModelId) => ({
      availabilityId: `${exactModelId}__${SAMBANOVA_PROVIDER_ID}`,
      observations: getSambaNovaClaimEvidence(
        exactModelId,
        rawModels,
        freeTierEntries,
        modelsDocument,
      ),
    }));
    sink.recordClaimEvidenceBatch(evidenceRecords, rateLimitsSource);
    setEvidenceExpectations(report, exactModelIds, [
      "catalog_listing",
      "free_plan_inclusion",
      "preview_restriction",
      "capacity_restriction",
      "account_eligibility",
      "pricing",
    ]);
  }

  report.finishedAt = new Date().toISOString();
  if (report.errors.length > 0 && report.status === "success") report.status = "partial";

  if (!dryRun) {
    sink.ensureSambaNovaProvider();
    sink.recordRun({
      id: uid("run"),
      collector: SAMBANOVA_PROVIDER_ID,
      startedAt,
      finishedAt: report.finishedAt,
      status: report.status,
      dryRun: false,
      modelsDiscovered: report.modelsDiscovered,
      freeModels: report.freeModels,
      modelsAdded: report.modelsAdded,
      modelsChanged: report.modelsChanged,
      modelsRemoved: report.modelsRemoved,
      freeRoutesAdded: report.freeRoutesAdded,
      freeRoutesRemoved: report.freeRoutesRemoved,
      errorCount: report.errors.length,
      warningCount: report.warnings.length,
      errorMessage: report.errorMessage,
      summary: JSON.stringify(report, null, 2),
    });
  }

  return report;
}

/** Human-readable one-line-per-section summary for CLI / logs. */
export function formatRunReport(report: CollectorRunReport): string {
  const display =
    report.collector === OPENROUTER_PROVIDER_ID
      ? "OpenRouter"
      : report.collector === GEMINI_PROVIDER_ID
        ? "Gemini"
      : report.collector === GROQ_PROVIDER_ID
        ? "Groq"
        : report.collector === SAMBANOVA_PROVIDER_ID
          ? "SambaNova"
        : report.collector;
  const lines: string[] = [];
  lines.push(`${display} collector run — ${report.dryRun ? "DRY RUN" : "LIVE"} — status: ${report.status}`);
  lines.push(`  models discovered : ${report.modelsDiscovered}`);
  lines.push(`  free models       : ${report.freeModels}`);
  lines.push(`  new models        : ${report.newModels.length}  (${report.newModels.slice(0, 8).join(", ")}${report.newModels.length > 8 ? " …" : ""})`);
  lines.push(`  existing models   : ${report.existingModels}`);
  lines.push(`  changed models    : ${report.changedModels.length}`);
  lines.push(`  new free routes   : ${report.newFreeRoutes.length}`);
  lines.push(`  changed free rts  : ${report.changedFreeRoutes.length}`);
  lines.push(`  reactivated rts   : ${report.reactivatedFreeRoutes.length}`);
  lines.push(`  removed free rts  : ${report.removedFreeRoutes.length}`);
  lines.push(`  errors            : ${report.errors.length}`);
  lines.push(`  warnings          : ${report.warnings.length}`);
  if (report.errorMessage) lines.push(`  error message    : ${report.errorMessage}`);
  for (const e of report.errors) lines.push(`    ! ${e}`);
  for (const w of report.warnings) lines.push(`    ~ ${w}`);
  return lines.join("\n");
}
