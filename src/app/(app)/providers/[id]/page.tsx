import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/JsonLd";
import { getProvider, getAvailability, getAllModels, getSources, getChanges, classifyFreshness } from "@/lib/queries";
import { isIndexableProvider } from "@/lib/seo";
import { buildDetailSocialMetadata } from "@/lib/social";
import { buildBreadcrumbList } from "@/lib/structured-data";
import { AccessBadge, BackLink, CategoryBadge, ConfidenceBadge, EmptyState, ExternalLink, FreshnessBadge, KV, OpenBadge, SectionHead, Signal, StatusIcon, StatusPill } from "@/components/ui";
import { formatQuota, daysAgo } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const p = getProvider(id);
  if (!p) return { title: "Provider not found", robots: { index: false, follow: false } };
  const title = `Free AI access via ${p.name}`;
  const description = `${p.name} provider details, free model availability, limits and signup requirements.`;
  return {
    title,
    description,
    alternates: { canonical: `/providers/${encodeURIComponent(id)}` },
    ...buildDetailSocialMetadata({
      title,
      description,
      path: `/providers/${encodeURIComponent(id)}`,
    }),
    ...(!isIndexableProvider(p) ? { robots: { index: false, follow: false } } : {}),
  };
}

export default async function ProviderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const p = getProvider(id);
  if (!p) notFound();

  const models = getAllModels();
  const modelMap = new Map(models.map((m) => [m.id, m]));
  const avail = getAvailability({ providerId: id, activeOnly: true }).filter((a) =>
    ["available", "limited", "degraded", "temporarily_free"].includes(a.status)
  );
  avail.sort((a, b) => (b.verificationConfidence === "verified" ? 1 : 0) - (a.verificationConfidence === "verified" ? 1 : 0));

  const sources = getSources({ providerId: id });
  const changes = getChanges().filter((c) => c.entityId.includes(id));

  return (
    <div className="flex flex-col gap-8">
      <JsonLd
        data={buildBreadcrumbList([
          { name: "Home", path: "/" },
          { name: "Providers", path: "/providers" },
          { name: p.name, path: `/providers/${encodeURIComponent(p.id)}` },
        ])}
      />
      <BackLink href="/providers">All providers</BackLink>

      <header className="grid lg:grid-cols-[minmax(0,1fr)_300px] gap-6 pb-6 border-b border-[var(--ink)]">
        <div className="flex flex-col gap-3 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <CategoryBadge category={p.category} />
            <StatusPill status={p.status} />
          </div>
          <h1 className="display text-[32px] sm:text-[42px]">{p.name}</h1>
          <ul className="flex items-center gap-x-4 gap-y-1 flex-wrap text-[13px]">
            {p.hasFreeTier && <li><Signal tone="info" strong>Free tier</Signal></li>}
            {p.freeCreditsAmount != null && <li><Signal tone="plum" strong>${p.freeCreditsAmount} free credits</Signal></li>}
            {p.id === "openrouter" && p.requiresPaymentMethod === false ? (
              <li>
                <ExternalLink href="https://openrouter.ai/pricing">
                  <Signal tone="ok" strong>Free plan: no payment method required</Signal>
                </ExternalLink>
              </li>
            ) : p.requiresPaymentMethod === false ? (
              <li><Signal tone="ok" strong>No card required</Signal></li>
            ) : null}
            {p.requiresPaymentMethod === true && <li><Signal tone="warn" strong>Payment method required</Signal></li>}
            {p.requiresPaymentMethod === null && <li><Signal tone="warn" strong>Payment requirement unknown</Signal></li>}
            <li><Signal tone="neutral">{p.requiresSignup ? "Signup required" : "No signup"}</Signal></li>
          </ul>
          {(p.websiteUrl || p.pricingUrl || p.apiDocsUrl) && (
            <div className="flex items-center gap-4 flex-wrap text-[13px] mt-1">
              {p.websiteUrl && <ExternalLink href={p.websiteUrl}>Website</ExternalLink>}
              {p.pricingUrl && <ExternalLink href={p.pricingUrl}>Pricing</ExternalLink>}
              {p.apiDocsUrl && <ExternalLink href={p.apiDocsUrl}>API docs</ExternalLink>}
            </div>
          )}
        </div>
        <aside className="sheet px-4 py-2 ruled self-start" aria-label="Provider facts">
          <KV label="Free models"><span className="num text-[18px] font-medium">{avail.length}</span></KV>
          {p.id === "groq" ? (
            <div id="groq-limit-scope" className="py-2 text-[12px] leading-relaxed text-[var(--fg-dim)]">
              <p>
                Published Free Plan limits vary by model. Your organization’s actual limits are shown in the Groq Console.
              </p>
              <p className="mt-1">
                <ExternalLink href="https://console.groq.com/docs/rate-limits">Official rate-limit table</ExternalLink>
                {" · Use the linked model pages below for recorded limits."}
              </p>
            </div>
          ) : (
            <>
              <KV label="Rate limit"><span className="num">{p.rateLimitRpm ? `${p.rateLimitRpm}/min` : "—"}</span></KV>
              <KV label="Daily limit"><span className="num">{p.dailyRequestLimit?.toLocaleString() ?? "—"}</span></KV>
            </>
          )}
          <KV label="Confidence"><ConfidenceBadge conf={p.verificationConfidence} /></KV>
          <div className="py-2 text-[11.5px] text-[var(--fg-mute)] num">verified {daysAgo(p.lastVerifiedAt)}</div>
        </aside>
      </header>

      {p.termsRestrictions && (
        <div className="notice" data-tone="warn">
          <span className="eyebrow block mb-1 tone-text">Terms &amp; restrictions</span>
          {p.termsRestrictions}
        </div>
      )}

      {p.id === "openrouter" && (
        <div id="openrouter-free-request-limits" className="notice" data-tone="info">
          <span className="eyebrow block mb-1 tone-text">OpenRouter free request limits</span>
          <p>
            OpenRouter’s platform limits for applicable model IDs ending in <code>:free</code> are 20 requests per minute and 50 per day below $10 in lifetime credit purchases, or 1,000 per day at $10 or more. OpenRouter currently grants the higher daily tier starting at $9 to absorb rounding and top-up fees. These caps apply across free variants, not as a separate quota per model, and do not show a visitor’s remaining allowance. The documentation scopes these limits to <code>:free</code> IDs; this note makes no claim about <code>openrouter/free</code>.
          </p>
          <p className="mt-2">
            <ExternalLink href="https://openrouter.ai/docs/api-reference/limits">OpenRouter limits documentation</ExternalLink>
          </p>
        </div>
      )}

      <section className="flex flex-col gap-3">
        <SectionHead title="Free models available here" count={avail.length} />
        {avail.length === 0 ? (
          <EmptyState>No currently-free models tracked for this provider.</EmptyState>
        ) : (
          <div className="sheet table-wrap scrollbar-thin">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Access</th>
                  <th>Free quota</th>
                  <th>Freshness</th>
                  <th>Confidence</th>
                  <th className="r">Verified</th>
                </tr>
              </thead>
              <tbody>
                {avail.map((a) => {
                  const m = modelMap.get(a.modelId);
                  if (!m) return null;
                  return (
                    <tr key={a.id}>
                      <td className="min-w-[200px]">
                        <span className="flex items-center gap-2">
                          <StatusIcon status={a.status} />
                          <Link href={`/models/${m.id}`} className="font-medium link-quiet">{m.name}</Link>
                          <OpenBadge open={m.isOpenSource} />
                        </span>
                      </td>
                      <td><AccessBadge type={a.accessType} short /></td>
                      <td className="num text-[12.5px] whitespace-nowrap">{formatQuota(a)}</td>
                      <td><FreshnessBadge tier={classifyFreshness(a)} /></td>
                      <td><ConfidenceBadge conf={a.verificationConfidence} /></td>
                      <td className="r num text-[12px] text-[var(--fg-mute)] whitespace-nowrap">{daysAgo(a.lastVerifiedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid md:grid-cols-2 gap-x-8 gap-y-10">
        <section className="flex flex-col gap-3">
          <SectionHead title="Sources" count={sources.length} />
          {sources.length === 0 ? <EmptyState>No sources linked.</EmptyState> : (
            <ul className="ruled">
              {sources.map((s) => (
                <li key={s.id}>
                  <a href={s.url} target="_blank" rel="noreferrer" className="row-link block py-2.5 px-1">
                    <span className="font-medium text-[13.5px] break-words">{s.title ?? s.url} <span aria-hidden className="text-[var(--fg-mute)]">↗</span></span>
                    {s.claimSupported && <span className="block text-[12.5px] text-[var(--fg-dim)] mt-0.5">{s.claimSupported}</span>}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="flex flex-col gap-3">
          <SectionHead title="Recent changes" count={changes.length} />
          {changes.length === 0 ? <EmptyState>No recorded changes.</EmptyState> : (
            <ul className="ruled">
              {changes.map((c) => (
                <li key={c.id} className="py-2.5 px-1">
                  <div className="flex items-center gap-2 text-[13px]">
                    <span className="mono text-[12px]">{c.fieldChanged}</span>
                    <span className="num text-[var(--fg-mute)] ml-auto text-[11px]">{daysAgo(c.detectedAt)}</span>
                  </div>
                  {c.notes && <div className="text-[12.5px] text-[var(--fg-dim)] mt-0.5">{c.notes}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
