import { getDataState, getLatestCollectorFreshnessRuns } from "@/lib/queries";
import { getCollectionAge } from "@/lib/collector-freshness";

/**
 * Distinguishes LIVE COLLECTOR data from DEMO/SEED data. When live OpenRouter
 * data has been imported, the banner no longer claims the entire application is
 * demo data — it communicates the accurate, mixed state instead.
 */
export async function DataBanner() {
  const state = getDataState();
  const collectorRuns = getLatestCollectorFreshnessRuns();
  const freshness = collectorRuns.map((run) => {
    const age = getCollectionAge(run.finishedAt);
    return { ...run, ...age, isStale: !run.refreshComplete || age.isStale };
  });
  const hasNoLiveCollectionHistory = state.hasLive && freshness.length === 0;
  const collectionIsStale = hasNoLiveCollectionHistory || freshness.some((run) => run.isStale);

  if (!state.hasSeed && !state.hasLive) return null;

  if (state.hasLive && state.hasSeed) {
    return (
      <BannerShell tone={collectionIsStale ? "warn" : "info"}>
        <Label tone={collectionIsStale ? "warn" : "ok"}>Live collector data</Label>
        <Label tone="seed">Seed demo data</Label>
        <span>
          Mixed dataset: <span className="num text-[var(--fg)]">{state.liveRouteCount}</span> live-collected route(s) from{" "}
          {state.liveProviders.join(", ")} coexist with <span className="num text-[var(--fg)]">{state.seedRouteCount}</span>{" "}
          curated seed/demo route(s). Verify against the linked official source before relying.
        </span>
        <CollectionFreshnessNotice runs={freshness} missingHistory={hasNoLiveCollectionHistory} />
      </BannerShell>
    );
  }

  if (state.hasLive) {
    return (
      <BannerShell tone={collectionIsStale ? "warn" : "ok"}>
        <Label tone={collectionIsStale ? "warn" : "ok"}>Live collector data</Label>
        <span>
          <span className="num text-[var(--fg)]">{state.liveRouteCount}</span> route(s) imported live from{" "}
          {state.liveProviders.join(", ")}. Auto-collected — confidence is <em>likely</em>, not human-verified. Verify
          against the linked source before relying.
        </span>
        <CollectionFreshnessNotice runs={freshness} missingHistory={hasNoLiveCollectionHistory} />
      </BannerShell>
    );
  }

  return (
    <BannerShell tone={collectionIsStale ? "warn" : "seed"}>
      <Label tone="seed">Demo data</Label>
      <span>
        This is a curated seed dataset to demonstrate the product. Free AI availability changes constantly — every entry
        carries a confidence level and last-verified date. Verify against the linked official source before relying on it.
      </span>
      <CollectionFreshnessNotice runs={freshness} missingHistory={false} />
    </BannerShell>
  );
}

function CollectionFreshnessNotice({
  runs,
  missingHistory,
}: {
  runs: Array<{
    collectorId: string;
    providerName: string;
    finishedAt: string;
    label: string;
    isStale: boolean;
    latestRunStatus: string;
    refreshComplete: boolean;
    refreshedClaimCount: number | null;
    requiredClaimCount: number | null;
  }>;
  missingHistory: boolean;
}) {
  if (runs.length === 0 && !missingHistory) return null;

  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {runs.map((run) => (
        <span key={`${run.providerName}-${run.finishedAt}`}>
          <Label tone={run.isStale ? "warn" : "ok"}>{run.providerName}</Label>{" "}
          {run.collectorId === "google"
            ? run.refreshComplete
              ? `Gemini evidence refreshed ${run.label}`
              : `latest Gemini ${run.latestRunStatus} refresh incomplete (${run.refreshedClaimCount ?? 0}/${run.requiredClaimCount ?? 24} required claims refreshed, ${run.label})`
            : `last collected ${run.label}`}
        </span>
      ))}
      {missingHistory && <span>Live collector data has no recorded successful run.</span>}
    </span>
  );
}

function BannerShell({ tone, children }: { tone: "ok" | "info" | "warn" | "seed"; children: React.ReactNode }) {
  return (
    <div role="note" data-tone={tone} className="border-b border-[var(--border)]" style={{ background: "var(--tone-bg)" }}>
      <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 py-2 flex items-baseline gap-x-3 gap-y-1 flex-wrap text-[12.5px] text-[var(--fg-dim)] leading-relaxed">
        {children}
      </div>
    </div>
  );
}

function Label({ tone, children }: { tone: "ok" | "warn" | "seed"; children: React.ReactNode }) {
  return (
    <span data-tone={tone} className="signal signal-strong mono uppercase text-[10.5px] tracking-[0.08em] font-semibold">
      {children}
    </span>
  );
}
