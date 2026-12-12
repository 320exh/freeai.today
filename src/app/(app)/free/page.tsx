import Link from "next/link";
import { FilterBar } from "@/components/FilterBar";
import { AccessBadge, ConfidenceBadge, EmptyState, PageHeader, Signal, StatusIcon, FRESHNESS_TONE } from "@/components/ui";
import { getAllProviders, getAllHarnesses } from "@/lib/queries";
import { buildFreeAccessRoutes, filterFreeAccessRoutes, type RouteFilters } from "@/lib/intelligence";
import { FRESHNESS_EMOJI_LABEL, FRESHNESS_LABELS, PAYMENT_LABELS, daysAgo } from "@/lib/format";
import type { AccessType, VerificationConfidence, FreshnessTier } from "@/lib/types";
import { compareExpirationDates, parseExpiringDays } from "@/lib/expiring";
import { CodingUseDocumentation } from "@/components/CodingUseDocumentation";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free Right Now — All Free AI Access Routes",
  description: "Every currently-free way to use AI models: direct APIs, aggregators, harnesses, and local runtimes. Filter by access type, capability, no-card requirement, and freshness.",
  alternates: { canonical: "/free" },
};

const KNOWN_ACCESS: AccessType[] = [
  "completely_free", "free_tier", "free_credits", "free_with_limits",
  "free_through_aggregator", "free_local", "temporarily_free", "community_unofficial", "direct_api", "free_through_harness",
];
const KNOWN_CONF: VerificationConfidence[] = ["verified", "likely", "unverified", "stale"];
const KNOWN_FRESH: FreshnessTier[] = ["live_verified", "likely", "unverified", "seed_demo", "stale", "expired", "unavailable"];

function csv<T extends string>(v: string | null, allowed: T[]): T[] | undefined {
  if (!v) return undefined;
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean) as T[];
  const f = parts.filter((p) => allowed.includes(p));
  return f.length ? f : undefined;
}
function booly(v: string | null): boolean | undefined {
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return undefined;
}
function num(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export default async function FreePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const get = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined)) ?? null;

  const filters: RouteFilters = {
    q: get("q")?.trim() || undefined,
    access: csv<AccessType>(get("access"), KNOWN_ACCESS),
    verified: csv<VerificationConfidence>(get("verified"), KNOWN_CONF),
    freshness: csv<FreshnessTier>(get("freshness"), KNOWN_FRESH),
    provider: get("provider") ? get("provider")!.split(",").filter(Boolean) : undefined,
    harness: get("harness")?.trim() || undefined,
    coding: booly(get("coding")) ?? false,
    reasoning: booly(get("reasoning")) ?? false,
    vision: booly(get("vision")) ?? false,
    toolCalling: booly(get("toolCalling")) ?? false,
    longContext: booly(get("longContext")) ?? false,
    openSource: booly(get("openSource")) ?? false,
    noCard: booly(get("nopay")) ?? false,
    noSignup: booly(get("nosignup")) ?? false,
    apiKeyRequired: get("apikey") ? (booly(get("apikey")) ?? null) : null,
    minContext: num(get("minctx")),
    expiring: parseExpiringDays(get("expiring")),
  };

  const expiringDays = filters.expiring;
  const allRoutes = buildFreeAccessRoutes();
  let routes = filterFreeAccessRoutes(allRoutes, filters);
  const sort = get("sort");
  routes = routes.sort(expiringDays === undefined
    ? sort === "coding"
      ? (a, b) =>
          (b.codingCapability ?? 0) - (a.codingCapability ?? 0) ||
          b.qualityScore.total - a.qualityScore.total
      : (a, b) => b.qualityScore.total - a.qualityScore.total
    : (a, b) => compareExpirationDates(a.expiresAt, b.expiresAt) || a.routeId.localeCompare(b.routeId));

  const providers = getAllProviders();
  const harnesses = getAllHarnesses();
  const totalFree = allRoutes.length;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Every free route"
        title="Free Right Now"
        lede={
          <>
            Every currently-free route to use an AI model — across direct APIs, aggregators, coding harnesses, and local
            runtimes. <span className="num text-[var(--fg)]">{routes.length}</span> of{" "}
            <span className="num text-[var(--fg)]">{totalFree}</span> free routes match your filters. Each route shows how it
            is free, its limits, freshness, and the evidence behind it.
            {expiringDays !== undefined && (
              <span className="block mt-1">
                Showing offers expiring within the next {expiringDays} days, ordered by expiry date.
              </span>
            )}
          </>
        }
      />

      <div className="grid lg:grid-cols-[290px_minmax(0,1fr)] gap-6 items-start">
        <FilterBar
          providers={providers}
          harnesses={harnesses}
          resultCount={routes.length}
          resultNoun={{ singular: "free route", plural: "free routes" }}
          showExpiring
        />

        <div className="min-w-0">
          {routes.length === 0 ? (
            <EmptyState
              action={
                <Link href="/free" className="btn btn-sm">
                  Reset filters
                </Link>
              }
            >
              No free routes match these filters.
              {filters.coding && (
                <span className="block mt-2">
                  With Coding selected, only routes whose model has a recorded coding score of 4/5 or higher can match.
                  A missing score does not establish whether a model can code.
                </span>
              )}
            </EmptyState>
          ) : (
            <ol className="sheet ruled overflow-hidden">
              {routes.map((r) => (
                <li key={r.routeId} className="px-4 py-4 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-x-4 gap-y-2 flex-wrap">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="mt-[6px]">
                        <StatusIcon status={r.status} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-x-2 flex-wrap">
                          <Link href={`/models/${r.modelId}`} className="font-semibold text-[15px] link-quiet">
                            {r.modelName}
                          </Link>
                          <span className="text-[12px] text-[var(--fg-mute)]">via</span>
                          <Link href={`/providers/${r.providerId}`} className="text-[13.5px] text-[var(--fg-dim)] hover:text-[var(--fg)] link-quiet">
                            {r.providerName}
                          </Link>
                        </div>
                        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-1.5">
                          <AccessBadge type={r.accessType} />
                          <Signal tone={FRESHNESS_TONE[r.freshness]} title={`Data freshness: ${FRESHNESS_LABELS[r.freshness]}`}>
                            {stripEmoji(FRESHNESS_EMOJI_LABEL[r.freshness])}
                          </Signal>
                          <ConfidenceBadge conf={r.verificationConfidence} />
                        </div>
                        <CodingUseDocumentation availabilityId={r.routeId} />
                      </div>
                    </div>
                    <div className="shrink-0 pl-[19px] sm:pl-0 flex items-baseline gap-2 sm:block sm:text-right" title="Access Quality Score">
                      <div className="num text-[22px] leading-none font-medium">{r.qualityScore.total}</div>
                      <div className="eyebrow !text-[10px] sm:mt-1">Quality</div>
                    </div>
                  </div>

                  <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-3 pl-[19px] pt-3 border-t border-dashed border-[var(--border)]">
                    <Field label="Free allowance" value={r.freeQuotaText} />
                    <Field label="Payment" value={PAYMENT_LABELS[r.paymentRequirement]} warn={r.paymentRequirement === "unknown"} />
                    <Field label="Access" value={[r.requiresApiKey ? "API key" : "No key", r.requiresSignup ? "Signup" : "No signup"].join(" · ")} />
                    <Field label="Context" value={r.tokenLimit ? r.tokenLimit.toLocaleString() : "Unknown"} />
                    <Field label="Capabilities" value={capabilitiesLabel(r)} />
                    <Field label="Harnesses" value={r.harnessCompatible.length ? r.harnessCompatible.join(", ") : "Unknown"} />
                    <Field label="API format" value={apiFormatLabel(r.accessType)} />
                    <Field label="Last checked" value={daysAgo(r.lastVerifiedAt)} />
                  </dl>

                  <details className="disclosure text-[12.5px] pl-[19px]">
                    <summary className="cursor-pointer text-[var(--fg-dim)] hover:text-[var(--fg)] select-none w-fit">Why is this free? &amp; evidence</summary>
                    <div className="mt-2 flex flex-col gap-1.5 border-l-2 border-[var(--border-strong)] pl-3">
                      <div className="text-[var(--fg-dim)] leading-relaxed">{r.explanation}</div>
                      <div className="text-[11.5px] text-[var(--fg-mute)] mono">
                        Provenance: {r.provenance.collectorId ? `live collector (${r.provenance.collectorId})` : r.provenance.sourceUrl ? "linked source" : "no linked source"} · verified by {r.provenance.verifiedBy ?? "—"} · {r.sourceCount} source(s)
                      </div>
                      {r.provenance.sourceUrl && (
                        <a href={r.provenance.sourceUrl} target="_blank" rel="noreferrer" className="link w-fit break-all">
                          {r.provenance.sourceTitle ?? r.provenance.sourceUrl} <span aria-hidden>↗</span>
                        </a>
                      )}
                      {r.qualityScore.unknownFlags.length > 0 && (
                        <div className="text-[11.5px] tone-text" data-tone="alert">Uncertainty: {r.qualityScore.unknownFlags.join(", ")}</div>
                      )}
                    </div>
                  </details>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}

function stripEmoji(label: string): string {
  // FRESHNESS_EMOJI_LABEL leads with a status emoji; the coloured signal replaces it.
  return label.replace(/^\S+\s+/, "");
}

function capabilitiesLabel(r: { codingCapability: number | null; visionSupport: boolean; reasoningSupport: boolean; toolCalling: boolean }): string {
  const chips: string[] = [];
  if (r.codingCapability) chips.push(`C${r.codingCapability}`);
  if (r.visionSupport) chips.push("Vision");
  if (r.reasoningSupport) chips.push("Reasoning");
  if (r.toolCalling) chips.push("Tools");
  return chips.length ? chips.join(" · ") : "—";
}

function apiFormatLabel(a: AccessType): string {
  if (a === "direct_api") return "Direct";
  if (a === "free_through_aggregator") return "Aggregator";
  if (a === "free_local") return "Local";
  if (a === "free_through_harness") return "Harness";
  return "—";
}

function Field({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className={`text-[12.5px] break-words ${warn ? "tone-text" : "text-[var(--fg)]"}`} data-tone={warn ? "warn" : undefined}>
        {value}
      </dd>
    </div>
  );
}
