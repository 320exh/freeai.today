import Link from "next/link";
import { getDashboardStats, getModelViews, rankModels, getModel } from "@/lib/queries";
import {
  CHANGE_CATEGORY_META,
  getCategorizedChanges,
  getExpiringFreeRoutes,
  getNewlyFree,
  getRecentlyRemoved,
} from "@/lib/intelligence";
import { ModelList } from "@/components/ModelCard";
import { EmptyState, Figure, FigureStrip, SectionHead, StatusIcon, type Tone } from "@/components/ui";
import { daysAgo } from "@/lib/format";
import { DEFAULT_EXPIRING_DAYS } from "@/lib/expiring";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free AI Dashboard",
  description: "See current free AI availability, provider coverage, recent changes, and the latest collection freshness.",
  alternates: { canonical: "/dashboard" },
};

const ALERT_TONE: Record<string, Tone> = {
  new: "ok",
  down: "bad",
  warn: "warn",
  info: "info",
  seed: "seed",
};

type Transition = ReturnType<typeof getNewlyFree>[number];

function TransitionList({
  items,
  sign,
  tone,
  empty,
  fallback,
}: {
  items: Transition[];
  sign: string;
  tone: Tone;
  empty: string;
  fallback: string;
}) {
  if (items.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <ul className="sheet ruled overflow-hidden">
      {items.slice(0, 8).map((t) => {
        const model = getModel(t.modelId);
        return (
          <li key={t.id}>
            <Link href={`/models/${t.modelId}`} className="row-link flex gap-3 px-4 py-3">
              <span data-tone={tone} className="num text-[13px] font-semibold w-3 shrink-0 tone-text" aria-hidden>
                {sign}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="font-semibold text-[14px] truncate">{model?.name ?? t.entityName ?? t.modelId}</span>
                  <span className="num text-[11px] text-[var(--fg-mute)] ml-auto shrink-0">{daysAgo(t.detectedAt)}</span>
                </span>
                <span className="block text-[12px] text-[var(--fg-dim)] mt-0.5">
                  {t.providerName ? `via ${t.providerName} · ` : ""}{t.notes ?? fallback}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default function DashboardPage() {
  const stats = getDashboardStats();
  const views = getModelViews().filter((m) => m.freeRouteCount > 0);
  const bestCoding = rankModels(views, (m) => (m.codingCapability ?? 0) >= 4).slice(0, 6);
  const newlyFree = getNewlyFree(30);
  const recentlyRemoved = getRecentlyRemoved(30);
  const expiring = getExpiringFreeRoutes(DEFAULT_EXPIRING_DAYS);
  const recentChanges = getCategorizedChanges(
    [...stats.newlyFree, ...stats.recentlyRemoved]
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || b.id.localeCompare(a.id))
      .slice(0, 8),
  );
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });

  return (
    <div className="flex flex-col gap-10">
      <header className="flex flex-col gap-4 pb-6 border-b border-[var(--ink)]">
        <div className="eyebrow">{today}</div>
        <h1 className="display text-[34px] sm:text-[48px] max-w-4xl">
          Which AI models can you use <span className="mark">for free</span>, right now?
        </h1>
        <p className="lede">
          A living database of free AI access — through APIs, aggregators, local runtimes, and coding harnesses. Every
          claim links to its source and shows when it was last verified.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Link href="/free" className="btn btn-primary">
            Browse free routes <span aria-hidden>→</span>
          </Link>
          <Link href="/best" className="btn">
            Best free models
          </Link>
          <Link href="/compare" className="btn">
            Compare
          </Link>
        </div>
      </header>

      <section aria-label="Key figures">
        <FigureStrip cols={5}>
          <Figure value={stats.totalFreeModels} label="Free models tracked" href="/models" />
          <Figure value={stats.freeApiProviders} label="Providers with free access" href="/providers" />
          <Figure value={stats.harnessFreeModels} label="Models free in harnesses" href="/harnesses" />
          <Figure value={stats.totalHarnesses} label="Coding harnesses" href="/harnesses" />
          <Figure value={stats.staleCount} label="Entries needing verification" sub="30+ days old" href="/admin" prefetch={false} tone={stats.staleCount > 0 ? "alert" : undefined} />
        </FigureStrip>
      </section>

      {stats.alerts.length > 0 && (
        <section aria-labelledby="alerts-h" className="flex flex-col gap-2">
          <h2 id="alerts-h" className="eyebrow">Alerts</h2>
          <ul className="flex flex-col gap-1.5">
            {stats.alerts.map((a, i) => {
              const tone = ALERT_TONE[a.level] ?? "neutral";
              const content = (
                <div className="notice flex items-center gap-3" data-tone={tone}>
                  <span className="signal signal-strong mono uppercase text-[10.5px] tracking-[0.08em]" data-tone={tone}>
                    {a.level}
                  </span>
                  <span className="text-[13.5px] text-[var(--fg)]">{a.text}</span>
                  {a.href && <span aria-hidden className="ml-auto text-[var(--fg-mute)]">→</span>}
                </div>
              );
              return <li key={i}>{a.href ? <Link href={a.href} prefetch={a.href !== "/admin"} className="block hover:opacity-90">{content}</Link> : content}</li>;
            })}
          </ul>
        </section>
      )}

      <section aria-label="Ending soon" className="flex flex-col gap-3">
        <SectionHead
          title="Ending soon"
          desc={`Free offers expiring within the next ${DEFAULT_EXPIRING_DAYS} days.`}
          count={expiring.length}
          href={`/free?expiring=${DEFAULT_EXPIRING_DAYS}`}
          linkLabel="All expiring offers"
        />
        {expiring.length === 0 ? (
          <EmptyState>No free offers are scheduled to expire in the next {DEFAULT_EXPIRING_DAYS} days.</EmptyState>
        ) : (
          <ul className="sheet ruled overflow-hidden">
            {expiring.slice(0, 8).map((route) => (
              <li key={route.routeId}>
                <Link
                  href={`/models/${encodeURIComponent(route.modelId)}`}
                  className="row-link flex items-center gap-3 px-4 py-3"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-[14px] truncate">{route.modelName}</span>
                    <span className="block text-[12px] text-[var(--fg-dim)] mt-0.5">via {route.providerName}</span>
                  </span>
                  <span className="num text-[12px] text-[var(--fg-mute)] whitespace-nowrap">
                    Ends {route.expiresAt?.slice(0, 10)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid lg:grid-cols-2 gap-x-8 gap-y-10">
        <div className="flex flex-col gap-3">
          <SectionHead title="Newly free" desc="Free routes detected in the last 30 days." href="/changes?cat=became_free" linkLabel="All" />
          <TransitionList items={newlyFree} sign="+" tone="ok" empty="No free routes became free recently." fallback="New free route detected." />
        </div>
        <div className="flex flex-col gap-3">
          <SectionHead title="Recently removed" desc="Free routes that ended in the last 30 days." href="/changes?cat=removed" linkLabel="All" />
          <TransitionList items={recentlyRemoved} sign="−" tone="bad" empty="No free routes were removed recently." fallback="Free route removed." />
        </div>
      </section>

      <section className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-x-8 gap-y-10">
        <div className="flex flex-col gap-3 min-w-0">
          <SectionHead title="Best free coding models" desc="Coding capability 4/5 or higher, ranked by calculated score." href="/best" linkLabel="Full rankings" />
          {bestCoding.length === 0 ? (
            <EmptyState>No free coding models ranked yet.</EmptyState>
          ) : (
            <ModelList models={bestCoding.map(({ view }) => view)} />
          )}
        </div>

        <div className="flex flex-col gap-3 min-w-0">
          <SectionHead title="Recent changes" href="/changes" linkLabel="History" />
          {recentChanges.length === 0 ? (
            <EmptyState>No recent changes recorded.</EmptyState>
          ) : (
            <ul className="ruled">
              {recentChanges.map((change) => {
                const isRemoval = change.category === "removed" || change.category === "became_paid";
                const from = change.oldValue ?? (isRemoval ? "Free access" : "No prior free route");
                const to = change.newValue ?? (isRemoval ? "No longer available" : "New free route");

                return (
                  <li key={change.id}>
                    <Link href="/changes" className="row-link block py-2.5 px-1">
                      <span className="flex items-center gap-2 text-[13px]">
                        <StatusIcon status={isRemoval ? "unavailable" : "available"} />
                        <span className="mono text-[12px]">{CHANGE_CATEGORY_META[change.category].label}</span>
                        <span className="min-w-0 truncate">{change.entityName}</span>
                        <span className="num text-[11px] text-[var(--fg-mute)] ml-auto whitespace-nowrap">
                          {daysAgo(change.detectedAt)}
                        </span>
                      </span>
                      <span className="block text-[12px] text-[var(--fg-dim)] mt-0.5 pl-[17px] break-words">
                        {change.providerName ? `via ${change.providerName} · ` : ""}{from} → {to}
                      </span>
                      {change.notes && (
                        <span className="block text-[12px] text-[var(--fg-dim)] mt-0.5 line-clamp-2 pl-[17px]">
                          {change.notes}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
