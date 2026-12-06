import Link from "next/link";
import { getAllProviders, getAvailability } from "@/lib/queries";
import { CategoryBadge, EmptyState, FreshnessBadge, PageHeader, StatusPill, Tag } from "@/components/ui";
import { daysAgo } from "@/lib/format";
import type { FreshnessTier } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free AI Providers & Aggregators",
  description: "Providers and aggregators offering free AI model access — free tiers, credits, rate limits, and signup requirements.",
  alternates: { canonical: "/providers" },
};

function providerTier(p: { dataOrigin?: string; verificationConfidence: string }): FreshnessTier {
  if (p.dataOrigin === "seed") return "seed_demo";
  if (p.verificationConfidence === "verified") return "live_verified";
  if (p.verificationConfidence === "likely") return "likely";
  return "unverified";
}

export default function ProvidersPage() {
  const providers = getAllProviders();
  const allAvail = getAvailability({ activeOnly: true });

  const counts = new Map<string, number>();
  for (const a of allAvail) {
    if (["available", "limited", "degraded", "temporarily_free"].includes(a.status)) {
      counts.set(a.providerId, (counts.get(a.providerId) ?? 0) + 1);
    }
  }

  const sorted = [...providers].sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0));

  const max = Math.max(1, ...sorted.map((p) => counts.get(p.id) ?? 0));
  const GRID = "md:grid md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_minmax(0,1.6fr)_minmax(0,1.1fr)] md:gap-5 md:items-center";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Directory"
        title="Providers & Aggregators"
        lede={
          <>
            <span className="num text-[var(--fg)]">{providers.length}</span> tracked, sorted by current free-model count.
            Each shows its current free-access footprint.
          </>
        }
      />

      {sorted.length === 0 ? (
        <EmptyState>No providers tracked yet.</EmptyState>
      ) : (
        <div className="sheet overflow-hidden">
          <div className={`hidden ${GRID} px-4 py-2 border-b border-[var(--border-strong)] eyebrow !text-[10.5px]`}>
            <span>Provider</span>
            <span>Free models</span>
            <span>Offer</span>
            <span>Status &amp; data</span>
          </div>
          <ul className="ruled">
            {sorted.map((p) => {
              const n = counts.get(p.id) ?? 0;
              return (
                <li key={p.id}>
                  <Link href={`/providers/${p.id}`} className={`row-link block px-4 py-3.5 ${GRID}`}>
                    <div className="min-w-0">
                      <div className="font-semibold text-[15px] truncate">{p.name}</div>
                      <CategoryBadge category={p.category} />
                    </div>
                    <div className="flex items-center gap-3 mt-2 md:mt-0">
                      <span className="num text-[18px] leading-none w-8 shrink-0">{n}</span>
                      <span className="text-[12px] text-[var(--fg-dim)] -ml-1 md:sr-only">free models</span>
                      <div className="bar flex-1 max-w-[140px]" aria-hidden>
                        <span style={{ width: `${(n / max) * 100}%` }} />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-2 md:mt-0">
                      {p.hasFreeTier && <Tag tone="info">Free tier</Tag>}
                      {p.freeCreditsAmount != null && <Tag tone="plum">${p.freeCreditsAmount} credits</Tag>}
                      {p.requiresPaymentMethod === false && <Tag tone="ok">No card</Tag>}
                      {!p.hasFreeTier && p.freeCreditsAmount == null && p.requiresPaymentMethod && (
                        <span className="text-[12px] text-[var(--fg-mute)]">—</span>
                      )}
                    </div>
                    <div className="flex flex-wrap md:flex-col gap-x-3 gap-y-0.5 mt-2 md:mt-0">
                      <StatusPill status={p.status} />
                      <FreshnessBadge tier={providerTier(p)} />
                      <span className="text-[11.5px] text-[var(--fg-mute)] num">verified {daysAgo(p.lastVerifiedAt)}</span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
