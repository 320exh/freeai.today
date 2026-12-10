import { DatabaseSync } from "node:sqlite";
import { config } from "dotenv";
import path from "node:path";
import { REGISTERED_COLLECTORS } from "../src/lib/collectors/registry";
import { GEMINI_EVIDENCE_MODEL_IDS } from "../src/lib/collectors/gemini-evidence";

export const OVERDUE_AFTER_MS = 90 * 60_000;
export const EXPIRY_WARNING_WITHIN_MS = 2 * 60 * 60_000;

export const CHECKED_COLLECTORS = REGISTERED_COLLECTORS;

// Required current-route claims in the deployed collector evidence contract.
const REQUIRED_CLAIMS: Record<string, readonly string[]> = {
  google: ["catalog_listing", "pricing", "lifecycle"],
  openrouter: ["catalog_listing", "pricing"],
  groq: ["catalog_listing", "free_plan_inclusion"],
  sambanova: [
    "catalog_listing",
    "free_plan_inclusion",
    "preview_restriction",
    "capacity_restriction",
    "account_eligibility",
    "pricing",
  ],
};

type Severity = "warning" | "failure";
type RunAssessment = "healthy" | "failed" | "incomplete" | "ambiguous" | "unknown";
type ProviderState = "healthy" | "warning" | "failure";
type Sample = Record<string, string>;

export interface CollectorRun {
  id: string | null;
  collector: string;
  startedAt: string | null;
  finishedAt: string | null;
  status: string | null;
  errorCount: number | null;
}

export interface RunHistory {
  [collectorId: string]: CollectorRun[];
}

export interface AvailabilityRoute {
  id: string;
  modelId: string;
  providerId: string;
  isActive: boolean;
  dataOrigin: string | null;
  collectionMode: string | null;
}

export interface ClaimEvidence {
  availabilityId: string;
  providerId: string;
  modelId: string;
  claimKey: string;
  valueJson: string | null;
  sourceId: string | null;
  sourceUrl: string | null;
  observedAt: string | null;
  freshnessTtlMs: number | null;
}

export interface FreshnessSnapshot {
  runs: Record<string, CollectorRun | null>;
  runHistory?: RunHistory;
  providerNames?: Record<string, string>;
  routes: AvailabilityRoute[];
  evidence: ClaimEvidence[];
}

export interface FreshnessIssue {
  code: string;
  severity: Severity;
  message: string;
  count?: number;
  samples?: Sample[];
}

export interface ProviderFreshness {
  id: string;
  name: string;
  state: ProviderState;
  runAssessment: RunAssessment;
  latestRun: {
    id: string | null;
    status: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    ageMinutes: number | null;
  } | null;
  evidence: {
    routesChecked: number;
    inactiveRoutesIncluded: number;
    requiredClaims: number;
    evaluatedRequiredClaims: number;
    ambiguousRequiredClaims: number;
    checkedClaims: number;
    expired: number;
    expiringWithinTwoHours: number;
    missingExpiry: number;
    explicitUnknowns: number;
    samples: {
      expired: Sample[];
      expiringWithinTwoHours: Sample[];
      missingExpiry: Sample[];
      explicitUnknowns: Sample[];
    };
  };
  issues: FreshnessIssue[];
  limitations: string[];
}

export interface FreshnessReport {
  ok: boolean;
  checkedAt: string;
  thresholds: { overdueRunMinutes: number; evidenceExpiryWarningHours: number };
  providers: ProviderFreshness[];
  limitations: string[];
  exitCode: 0 | 1;
}

type RawRow = Record<string, unknown>;

const SAMPLE_LIMIT = 5;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function number(value: unknown): number | null {
  const result = typeof value === "bigint" ? Number(value) : value;
  return typeof result === "number" && Number.isFinite(result) ? result : null;
}

function dbPath(value?: string): string {
  const configured = value ?? process.env.FREEAI_DB_PATH ?? path.join("data", "freeai.db");
  if (configured === ":memory:") throw new Error("A file-backed database is required.");
  return path.resolve(configured);
}

/** Does not import getDb(): that module performs schema setup and migrations. */
export function openReadOnlyFreshnessDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(dbPath(file), { readOnly: true });
  db.exec("PRAGMA query_only = ON");
  return db;
}

function columnsFor(db: DatabaseSync, table: string): Set<string> {
  return new Set(
    db.prepare(`PRAGMA table_info("${table}")`).all()
      .map((row: RawRow) => text(row.name))
      .filter((name): name is string => name !== null),
  );
}

function assertSchema(db: DatabaseSync): void {
  const required: Record<string, readonly string[]> = {
    collector_runs: [
      "id", "collector", "started_at", "finished_at", "status", "dry_run", "error_count",
    ],
    providers: ["id", "name"],
    availability: [
      "id", "model_id", "provider_id", "is_active", "data_origin", "collection_mode",
    ],
    availability_claim_evidence: [
      "availability_id", "claim_key", "value_json", "source_id", "source_url",
      "observed_at", "freshness_ttl_ms",
    ],
  };
  const issues = Object.entries(required).flatMap(([table, names]) => {
    const columns = columnsFor(db, table);
    return columns.size === 0
      ? [`${table} (table missing)`]
      : names.filter((name) => !columns.has(name)).map((name) => `${table}.${name}`);
  });
  if (issues.length) {
    throw new Error(`Database schema is incompatible; missing ${issues.join(", ")}.`);
  }
}

function mapRun(row: RawRow): CollectorRun {
  return {
    id: text(row.id),
    collector: text(row.collector) ?? "",
    startedAt: text(row.started_at),
    finishedAt: text(row.finished_at),
    status: text(row.status),
    errorCount: number(row.error_count),
  };
}

function readSnapshot(db: DatabaseSync): FreshnessSnapshot {
  assertSchema(db);
  const ids = CHECKED_COLLECTORS.map(({ id }) => id);
  const slots = ids.map(() => "?").join(", ");
  const allRuns = db.prepare(
    `SELECT id, collector, started_at, finished_at, status, error_count
       FROM collector_runs
      WHERE collector IN (${slots}) AND dry_run = 0
      ORDER BY collector, started_at DESC, finished_at DESC`,
  ).all(...ids) as RawRow[];
  const runHistory: RunHistory = Object.fromEntries(ids.map((id) => [id, []]));
  for (const row of allRuns) {
    const run = mapRun(row);
    (runHistory[run.collector] ??= []).push(run);
  }
  const runs = Object.fromEntries(ids.map((id) => [id, runHistory[id][0] ?? null]));
  const names = db.prepare(
    `SELECT id, name FROM providers WHERE id IN (${slots})`,
  ).all(...ids).reduce((result: Record<string, string>, row: RawRow) => {
    const id = text(row.id);
    const name = text(row.name);
    if (id && name) result[id] = name;
    return result;
  }, {});
  const routes = db.prepare(
    `SELECT id, model_id, provider_id, is_active, data_origin, collection_mode
       FROM availability WHERE provider_id IN (${slots})`,
  ).all(...ids).flatMap((row: RawRow): AvailabilityRoute[] => {
    const id = text(row.id);
    const modelId = text(row.model_id);
    const providerId = text(row.provider_id);
    if (!id || !modelId || !providerId) return [];
    return [{
      id,
      modelId,
      providerId,
      isActive: row.is_active === true || row.is_active === 1 || row.is_active === BigInt(1),
      dataOrigin: text(row.data_origin),
      collectionMode: text(row.collection_mode),
    }];
  });

  const evidence = db.prepare(
    `SELECT e.availability_id, a.provider_id, a.model_id, e.claim_key,
            e.value_json, e.source_id, e.source_url, e.observed_at, e.freshness_ttl_ms
       FROM availability_claim_evidence e
       JOIN availability a ON a.id = e.availability_id
      WHERE a.provider_id IN (${slots})`,
  ).all(...ids).flatMap((row: RawRow): ClaimEvidence[] => {
    const availabilityId = text(row.availability_id);
    const providerId = text(row.provider_id);
    const modelId = text(row.model_id);
    const claimKey = text(row.claim_key);
    if (!availabilityId || !providerId || !modelId || !claimKey) return [];
    return [{
      availabilityId,
      providerId,
      modelId,
      claimKey,
      valueJson: text(row.value_json),
      sourceId: text(row.source_id),
      sourceUrl: text(row.source_url),
      observedAt: text(row.observed_at),
      freshnessTtlMs: number(row.freshness_ttl_ms),
    }];
  });
  return { runs, runHistory, providerNames: names, routes, evidence };
}

function record(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function runWindow(run: CollectorRun, now = Number.POSITIVE_INFINITY): [number, number] | null {
  const start = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const finish = run.finishedAt ? Date.parse(run.finishedAt) : Number.NaN;
  return Number.isFinite(start) && Number.isFinite(finish) &&
    finish >= start && finish <= now ? [start, finish] : null;
}

function observedAt(evidence: ClaimEvidence): number {
  return evidence.observedAt ? Date.parse(evidence.observedAt) : Number.NaN;
}

function observedDuringRun(evidence: ClaimEvidence, run: CollectorRun, now = Number.POSITIVE_INFINITY): boolean {
  const window = runWindow(run, now);
  const observed = observedAt(evidence);
  return !!window && Number.isFinite(observed) && observed >= window[0] && observed <= window[1];
}

function sameRun(left: CollectorRun, right: CollectorRun): boolean {
  if (left.id && right.id) return left.id === right.id;
  return left === right;
}

type Attribution = "attributed" | "ambiguous" | "outside-run";

function attributeEvidence(
  evidence: ClaimEvidence,
  target: CollectorRun,
  history: readonly CollectorRun[],
  now: number,
): Attribution {
  if (!observedDuringRun(evidence, target, now)) return "outside-run";
  const matching = history.filter((run) => observedDuringRun(evidence, run, now));
  if (matching.length > 1) return "ambiguous";
  return matching.length === 1 && sameRun(matching[0], target)
    ? "attributed"
    : "outside-run";
}

function exactModelId(route: AvailabilityRoute): string {
  return route.providerId === "openrouter" && route.modelId.startsWith("openrouter__")
    ? route.modelId.slice("openrouter__".length)
    : route.modelId;
}

const GEMINI_LIFECYCLE_STATUSES = new Set([
  "current",
  "current_restricted",
  "scheduled_shutdown",
  "deprecated_alias",
  "shutdown",
  "unknown",
]);
const GEMINI_PRICING_CLASSIFICATIONS = new Set([
  "free_tier",
  "free_tier_via_redirect",
  "paid",
  "unknown",
]);

function isEvaluatedGeminiClaim(
  evidence: ClaimEvidence,
  modelId: string,
  value: Record<string, unknown> | null,
): value is Record<string, unknown> {
  if (
    !evidence.sourceId ||
    !evidence.sourceUrl ||
    evidence.freshnessTtlMs == null ||
    evidence.freshnessTtlMs <= 0 ||
    !value ||
    value.exactModelId !== modelId
  ) {
    return false;
  }
  switch (evidence.claimKey) {
    case "catalog_listing":
      return typeof value.listed === "boolean" &&
        typeof value.publicDocsMentioned === "boolean";
    case "pricing": {
      const classification = String(value.classification);
      if (
        !GEMINI_PRICING_CLASSIFICATIONS.has(classification) ||
        typeof value.publishedFreeTier !== "boolean"
      ) return false;
      return classification === "free_tier" || classification === "free_tier_via_redirect"
        ? value.publishedFreeTier
        : !value.publishedFreeTier;
    }
    case "lifecycle":
      return GEMINI_LIFECYCLE_STATUSES.has(String(value.status));
    default:
      return false;
  }
}

function hasExplicitUnknown(value: Record<string, unknown>): boolean {
  return Object.values(value).some(
    (item) => typeof item === "string" && item.trim().toLowerCase() === "unknown",
  );
}

function issue(
  code: string,
  severity: Severity,
  message: string,
  count?: number,
  samples?: Sample[],
): FreshnessIssue {
  return {
    code,
    severity,
    message,
    ...(count === undefined ? {} : { count }),
    ...(samples?.length ? { samples: samples.slice(0, SAMPLE_LIMIT) } : {}),
  };
}

function checkProvider(
  collector: (typeof CHECKED_COLLECTORS)[number],
  snapshot: FreshnessSnapshot,
  now: number,
): ProviderFreshness {
  const run = snapshot.runs[collector.id] ?? null;
  const history = snapshot.runHistory?.[collector.id] ?? (run ? [run] : []);
  const issues: FreshnessIssue[] = [];
  const limitations: string[] = [];
  let runAssessment: RunAssessment = "unknown";
  const start = run?.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const runWindowKnown = run ? runWindow(run, now) !== null : false;
  const latestRun = run ? {
    id: run.id,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    ageMinutes: Number.isFinite(start) ? Math.floor((now - start) / 60_000) : null,
  } : null;

  if (!run) {
    issues.push(issue("missed_run", "warning", "No non-dry collector run is recorded."));
  } else {
    const age = now - start;
    if (!Number.isFinite(start)) {
      limitations.push("Latest run has a missing or invalid started_at timestamp.");
    } else if (age < 0) {
      limitations.push("Latest run starts in the future; schedule age cannot be trusted.");
    } else if (age >= OVERDUE_AFTER_MS) {
      issues.push(issue(
        "missed_run",
        "warning",
        `Latest scheduled run is ${Math.floor(age / 60_000)} minutes old; threshold is 90 minutes.`,
      ));
    }

    if (run.status === "failed") {
      runAssessment = "failed";
      issues.push(issue(
        "run_failed",
        "failure",
        `Latest non-dry collector run failed${run.errorCount == null ? "" : ` (${run.errorCount} error(s))`}.`,
      ));
    } else if (run.status === "partial" && collector.id === "google") {
      runAssessment = "unknown"; // resolved after checking required claim observations
    } else if (run.status === "success" && run.errorCount === 0 && runWindowKnown) {
      runAssessment = "healthy";
    } else {
      runAssessment = "incomplete";
      issues.push(issue(
        "run_incomplete",
        "warning",
        "Latest run has an incomplete status, error count, or completion timestamp.",
      ));
      if (run.status === "partial") {
        limitations.push(
          "The deployed release does not define a required-claim completeness contract for this partial non-Gemini run.",
        );
      }
    }
  }

  // The sink preserves production-origin rows while updating live routes.
  const routeRows = snapshot.routes.filter((route) =>
    route.providerId === collector.id &&
    (route.dataOrigin === "live_collector" || route.dataOrigin === "production") &&
    route.collectionMode === "live",
  );
  const evidenceRows = snapshot.evidence.filter((item) => item.providerId === collector.id);
  const byRoute = new Map<string, ClaimEvidence[]>();
  for (const item of evidenceRows) {
    const rows = byRoute.get(item.availabilityId) ?? [];
    rows.push(item);
    byRoute.set(item.availabilityId, rows);
  }
  const touchedRoutes = new Set(
    evidenceRows.filter((item) => run && observedDuringRun(item, run, now))
      .map((item) => item.availabilityId),
  );
  const currentRoutes: AvailabilityRoute[] = collector.id === "google"
    ? GEMINI_EVIDENCE_MODEL_IDS.map((modelId) => routeRows.find(
      (route) => route.id === `${modelId}__google`,
    ) ?? {
      id: `${modelId}__google`,
      modelId,
      providerId: "google",
      isActive: false,
      dataOrigin: "live_collector",
      collectionMode: "live",
    })
    : routeRows.filter((route) => route.isActive || touchedRoutes.has(route.id));

  const evidence = {
    routesChecked: currentRoutes.length,
    inactiveRoutesIncluded: currentRoutes.filter((route) => !route.isActive).length,
    requiredClaims: currentRoutes.reduce(
      (total) => total + (REQUIRED_CLAIMS[collector.id]?.length ?? 0),
      0,
    ),
    evaluatedRequiredClaims: 0,
    ambiguousRequiredClaims: 0,
    checkedClaims: 0,
    expired: 0,
    expiringWithinTwoHours: 0,
    missingExpiry: 0,
    explicitUnknowns: 0,
    samples: { expired: [] as Sample[], expiringWithinTwoHours: [] as Sample[], missingExpiry: [] as Sample[], explicitUnknowns: [] as Sample[] },
  };
  const expiredSamples: Sample[] = [];
  const expiringSamples: Sample[] = [];
  const missingSamples: Sample[] = [];
  const unknownSamples: Sample[] = [];
  const required = REQUIRED_CLAIMS[collector.id] ?? [];
  const requiredFailures: Sample[] = [];
  const ambiguousSamples: Sample[] = [];

  for (const route of currentRoutes) {
    const items = byRoute.get(route.id) ?? [];
    const byKey = new Map(items.map((item) => [item.claimKey, item]));
    for (const claimKey of required) {
      if (!byKey.has(claimKey)) {
        evidence.missingExpiry++;
        missingSamples.push({
          availabilityId: route.id,
          claimKey,
          reason: "required evidence row is missing; expiry cannot be calculated",
        });
      }
    }
    for (const item of items) {
      evidence.checkedClaims++;
      const observed = item.observedAt ? Date.parse(item.observedAt) : Number.NaN;
      const ttl = item.freshnessTtlMs;
      const base = { availabilityId: route.id, claimKey: item.claimKey };
      if (!Number.isFinite(observed) || observed > now || ttl == null || ttl <= 0) {
        evidence.missingExpiry++;
        missingSamples.push({
          ...base,
          reason: !Number.isFinite(observed) || observed > now
            ? "observed_at is missing, invalid, or in the future"
            : "freshness_ttl_ms is missing or non-positive",
        });
        continue;
      }

      const expires = observed + ttl;
      if (!Number.isFinite(expires) || !Number.isFinite(new Date(expires).getTime())) {
        evidence.missingExpiry++;
        missingSamples.push({ ...base, reason: "computed expiry is outside the supported date range" });
        continue;
      }
      if (expires <= now) {
        evidence.expired++;
        expiredSamples.push({ ...base, expiresAt: new Date(expires).toISOString() });
      } else if (expires - now <= EXPIRY_WARNING_WITHIN_MS) {
        evidence.expiringWithinTwoHours++;
        expiringSamples.push({ ...base, expiresAt: new Date(expires).toISOString() });
      }
      const value = record(item.valueJson);
      const modelId = exactModelId(route);
      const validClaim = collector.id === "google"
        ? isEvaluatedGeminiClaim(item, modelId, value)
        : value?.exactModelId === modelId;
      if (
        expires > now &&
        validClaim &&
        value &&
        hasExplicitUnknown(value)
      ) {
        evidence.explicitUnknowns++;
        unknownSamples.push({ ...base, observedAt: item.observedAt ?? "" });
      }
    }
  }

  evidence.samples = {
    expired: expiredSamples.slice(0, SAMPLE_LIMIT),
    expiringWithinTwoHours: expiringSamples.slice(0, SAMPLE_LIMIT),
    missingExpiry: missingSamples.slice(0, SAMPLE_LIMIT),
    explicitUnknowns: unknownSamples.slice(0, SAMPLE_LIMIT),
  };
  if (evidence.expired) {
    issues.push(issue("evidence_expired", "failure", `${evidence.expired} claim(s) are expired.`, evidence.expired, expiredSamples));
  }
  if (evidence.expiringWithinTwoHours) {
    issues.push(issue("evidence_expiring", "warning", `${evidence.expiringWithinTwoHours} claim(s) expire within two hours.`, evidence.expiringWithinTwoHours, expiringSamples));
  }
  if (evidence.missingExpiry) {
    issues.push(issue("evidence_missing_expiry", "warning", `${evidence.missingExpiry} claim(s) have no usable expiry or required evidence row.`, evidence.missingExpiry, missingSamples));
  }

  if (
    collector.id === "google" &&
    run &&
    (run.status === "success" || run.status === "partial") &&
    run.errorCount === 0 &&
    runWindowKnown
  ) {
    const finishedAt = Date.parse(run.finishedAt!);
    for (const route of currentRoutes) {
      const claims = new Map((byRoute.get(route.id) ?? []).map((item) => [item.claimKey, item]));
      for (const claimKey of required) {
        const item = claims.get(claimKey);
        const value = item ? record(item.valueJson) : null;
        const modelId = exactModelId(route);
        if (!item) {
          requiredFailures.push({
            availabilityId: route.id,
            claimKey,
            reason: "required evidence row is missing",
          });
          continue;
        }
        let reason: string | null = null;
        if (!observedDuringRun(item, run, now)) {
          reason = "not observed within the latest run window";
        } else if (
          item.freshnessTtlMs == null ||
          item.freshnessTtlMs <= 0 ||
          observedAt(item) + item.freshnessTtlMs < finishedAt
        ) {
          reason = "no positive TTL covering the run finish";
        } else if (!isEvaluatedGeminiClaim(item, modelId, value)) {
          reason = "claim payload does not satisfy the deployed exact-ID evaluation contract";
        }
        if (reason) {
          requiredFailures.push({ availabilityId: route.id, claimKey, reason });
          continue;
        }
        const attribution = attributeEvidence(item, run, history, now);
        if (attribution === "ambiguous") {
          evidence.ambiguousRequiredClaims++;
          ambiguousSamples.push({
            availabilityId: route.id,
            claimKey,
            observedAt: item.observedAt ?? "",
            reason: "observed_at falls inside multiple non-dry run windows",
          });
        } else if (attribution === "attributed") {
          evidence.evaluatedRequiredClaims++;
        } else {
          requiredFailures.push({
            availabilityId: route.id,
            claimKey,
            reason: "evidence cannot be attributed to the latest run",
          });
        }
      }
    }

    if (requiredFailures.length) {
      runAssessment = "incomplete";
      issues.push(issue(
        "run_incomplete",
        "warning",
        `Gemini refresh is incomplete: ${requiredFailures.length} of ${evidence.requiredClaims} required claim checks were not established.`,
        requiredFailures.length,
        requiredFailures,
      ));
    } else if (evidence.ambiguousRequiredClaims) {
      runAssessment = "ambiguous";
      issues.push(issue(
        "run_attribution_ambiguous",
        "warning",
        `${evidence.ambiguousRequiredClaims} required claim(s) fall within overlapping run windows; refresh completeness is unconfirmed.`,
        evidence.ambiguousRequiredClaims,
        ambiguousSamples,
      ));
    } else if (evidence.evaluatedRequiredClaims === evidence.requiredClaims) {
      runAssessment = "healthy";
    } else {
      runAssessment = "unknown";
      limitations.push("Gemini required-claim coverage could not be established from the available SQLite rows.");
    }
  } else if (
    collector.id === "google" &&
    run &&
    (run.status === "success" || run.status === "partial")
  ) {
    runAssessment = "incomplete";
    if (!issues.some((item) => item.code === "run_incomplete")) {
      issues.push(issue(
        "run_incomplete",
        "warning",
        "Gemini run has a nonzero error count or no valid completed run window.",
      ));
    }
  }

  if (evidence.ambiguousRequiredClaims > 0) {
    limitations.push(
      "Claim evidence rows have no collector-run ID; observations inside overlapping windows cannot confirm which run wrote them.",
    );
  }

  const state: ProviderState = issues.some((item) => item.severity === "failure")
    ? "failure"
    : issues.length ? "warning" : "healthy";
  return {
    id: collector.id,
    name: snapshot.providerNames?.[collector.id] ?? collector.name,
    state,
    runAssessment,
    latestRun,
    evidence,
    issues,
    limitations,
  };
}

export function evaluateFreshness(snapshot: FreshnessSnapshot, now = Date.now()): FreshnessReport {
  const providers = CHECKED_COLLECTORS.map((collector) => checkProvider(collector, snapshot, now));
  const exitCode = providers.some((provider) => provider.issues.length) ? 1 : 0;
  return {
    ok: exitCode === 0,
    checkedAt: new Date(now).toISOString(),
    thresholds: { overdueRunMinutes: 90, evidenceExpiryWarningHours: 2 },
    providers,
    limitations: [
      "Claim evidence has no collector-run ID; attribution uses observed_at within the run window, so overlapping runs are ambiguous.",
      "Gemini completeness checks the collector's configured eight exact model IDs, including inactive/withheld routes; non-Gemini evidence checks cover live routes represented in SQLite.",
      "SQLite cannot establish coverage for catalog entries with no route/evidence row, except for Gemini's configured exact-ID set.",
    ],
    exitCode,
  };
}

export function checkFreshnessDatabase(file: string, now = Date.now()): FreshnessReport {
  const db = openReadOnlyFreshnessDatabase(file);
  try {
    return evaluateFreshness(readSnapshot(db), now);
  } finally {
    db.close();
  }
}

function usage(): string {
  return [
    "Usage: npx tsx scripts/check-collector-freshness.ts [--db <path>]",
    "Reads SQLite in read-only mode; defaults to FREEAI_DB_PATH or data/freeai.db.",
    "JSON output: exit 0=healthy, 1=findings, 2=checker/schema error.",
  ].join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    return;
  }
  config({ path: ".env.local", quiet: true });
  try {
    const index = args.indexOf("--db");
    const file = index < 0 ? dbPath() : args[index + 1];
    if (!file || file.startsWith("--")) throw new Error("--db requires a SQLite file path.");
    const report = checkFreshnessDatabase(file);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.exitCode;
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      checkedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
      limitations: ["No provider result is inferred when SQLite is unreadable or its schema is incompatible."],
      exitCode: 2,
    }, null, 2));
    process.exitCode = 2;
  }
}

if (process.argv[1]?.endsWith("check-collector-freshness.ts")) main();
