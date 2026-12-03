import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/JsonLd";
import { getHarness, getHarnessCompat, getAllModels, getAvailability, getProvider } from "@/lib/queries";
import { isIndexableHarness } from "@/lib/seo";
import { buildDetailSocialMetadata } from "@/lib/social";
import { buildBreadcrumbList } from "@/lib/structured-data";
import { BackLink, Caps, ConfidenceBadge, EmptyState, ExternalLink, OpenBadge, SectionHead, Signal, Tag } from "@/components/ui";
import { SetupSnippet } from "@/components/SetupSnippet";
import { formatQuota, daysAgo } from "@/lib/format";
import { buildSetupSnippet } from "@/lib/setup-snippets";
import type { Availability } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const h = getHarness(id);
  if (!h) return { title: "Harness not found", robots: { index: false, follow: false } };
  const title = `Free models for ${h.name}`;
  const description = `${h.name} coding-harness compatibility, authentication methods and setup details for free AI models.`;
  return {
    title,
    description,
    alternates: { canonical: `/harnesses/${encodeURIComponent(id)}` },
    ...buildDetailSocialMetadata({
      title,
      description,
      path: `/harnesses/${encodeURIComponent(id)}`,
    }),
    ...(!isIndexableHarness(id) ? { robots: { index: false, follow: false } } : {}),
  };
}

export default async function HarnessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const h = getHarness(id);
  if (!h) notFound();

  const models = getAllModels();
  const modelMap = new Map(models.map((m) => [m.id, m]));
  const hc = getHarnessCompat({ harnessId: id });
  const avail = getAvailability({ activeOnly: true });
  const availMap = new Map<string, Availability[]>();
  for (const route of avail) {
    const key = `${route.modelId}__${route.providerId}`;
    const matching = availMap.get(key) ?? [];
    matching.push(route);
    availMap.set(key, matching);
  }

  const rows = hc
    .map((c) => {
      const m = modelMap.get(c.modelId);
      const p = c.providerId ? getProvider(c.providerId) : null;
      const matchingRoutes = c.providerId ? availMap.get(`${c.modelId}__${c.providerId}`) ?? [] : [];
      const a = matchingRoutes[0] ?? null;
      const setupAvailability = matchingRoutes.length === 1 ? a : null;
      return { c, m, p, a, setupAvailability };
    })
    .filter((r) => r.m)
    .sort((x, y) => (y.c.freeStatus === "free" ? 1 : 0) - (x.c.freeStatus === "free" ? 1 : 0));

  const freeCount = rows.filter((r) => r.c.freeStatus === "free").length;

  return (
    <div className="flex flex-col gap-8">
      <JsonLd
        data={buildBreadcrumbList([
          { name: "Home", path: "/" },
          { name: "Harnesses", path: "/harnesses" },
          { name: h.name, path: `/harnesses/${encodeURIComponent(h.id)}` },
        ])}
      />
      <BackLink href="/harnesses">All harnesses</BackLink>

      <header className="flex flex-col gap-3 pb-6 border-b border-[var(--ink)]">
        <div className="eyebrow">Coding harness</div>
        <h1 className="display text-[32px] sm:text-[42px]">Free models for {h.name}</h1>
        <p className="lede">{h.description}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          {h.websiteUrl && <ExternalLink href={h.websiteUrl}>Website</ExternalLink>}
          {h.documentationUrl && <ExternalLink href={h.documentationUrl}>Docs</ExternalLink>}
          {(h.supportsCustomOpenaiEndpoint || h.supportsAnthropicEndpoint || h.supportsOpenrouterRouting || h.authMethods.length > 0) && (
            <span className="flex flex-wrap items-center gap-1.5">
              {h.supportsCustomOpenaiEndpoint && <Tag>OpenAI-compatible EP</Tag>}
              {h.supportsAnthropicEndpoint && <Tag>Anthropic EP</Tag>}
              {h.supportsOpenrouterRouting && <Tag>OpenRouter</Tag>}
              {h.authMethods.map((am) => <Tag key={am}>{am}</Tag>)}
            </span>
          )}
        </div>
      </header>

      <section className="flex flex-col gap-3">
        <SectionHead
          title={`${rows.length} compatibility record(s)`}
          desc={
            <>
              <span className="num text-[var(--fg)]">{freeCount}</span> marked free. Free records are listed first.
              Setup references use recorded route values only; unknown fields should be checked against the linked source and harness documentation.
            </>
          }
        />
        {rows.length === 0 ? (
          <EmptyState>No compatibility records for this harness yet.</EmptyState>
        ) : (
          <div className="sheet table-wrap scrollbar-thin">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Provider</th>
                  <th>Auth</th>
                  <th>Free limit</th>
                  <th>Difficulty</th>
                  <th>Setup reference</th>
                  <th>Compat</th>
                  <th>Last verified</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ c, m, p, a, setupAvailability }) => {
                  const snippet = buildSetupSnippet({
                    apiFormat: setupAvailability?.apiFormat,
                    endpoint: setupAvailability?.customEndpointUrl,
                    modelId: c.modelId,
                    authMethod: c.authMethod,
                    requiresApiKey: c.requiresApiKey,
                  });
                  const sourceUrl = c.sourceUrl ?? setupAvailability?.sourceUrl ?? null;

                  return (
                    <tr key={c.id}>
                      <td className="min-w-[200px]">
                        <span className="flex items-center gap-2">
                          <Link href={`/models/${m!.id}`} className="font-medium link-quiet">{m!.name}</Link>
                          <OpenBadge open={m!.isOpenSource} />
                        </span>
                        <Caps className="mt-0.5" coding={m!.codingCapability} vision={m!.visionSupport} />
                      </td>
                      <td className="text-[var(--fg-dim)] whitespace-nowrap">{p ? <Link href={`/providers/${p.id}`} className="link-quiet hover:text-[var(--fg)]">{p.name}</Link> : "any"}</td>
                      <td className="whitespace-nowrap">{c.requiresApiKey ? "API key" : "None"}</td>
                      <td className="num text-[12px] whitespace-nowrap">{a ? formatQuota(a) : "—"}</td>
                      <td className="capitalize">{c.setupDifficulty ?? "—"}</td>
                      <td className="min-w-[270px]">
                        <div className="flex flex-col items-start gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <ConfidenceBadge conf={c.verificationConfidence} />
                            {sourceUrl
                              ? <ExternalLink href={sourceUrl}>Evidence</ExternalLink>
                              : <span className="text-[11px] text-[var(--fg-mute)]">No source linked</span>}
                          </div>
                          <SetupSnippet label={`${h.name} · ${m!.name}`} snippet={snippet} />
                        </div>
                      </td>
                      <td className="whitespace-nowrap">
                        {c.freeStatus === "free" ? <Signal tone="ok" strong>Free</Signal> : <span className="text-[var(--fg-dim)]">{c.freeStatus ?? "—"}</span>}
                        {c.worksWithCustomEndpoint && <span className="block text-[var(--fg-mute)] text-[11px] mono">custom EP</span>}
                      </td>
                      <td>
                        <span className="num text-[11px] text-[var(--fg-mute)]">{daysAgo(c.lastVerifiedAt)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.some((r) => r.c.knownLimitations) && (
          <div className="notice" data-tone="warn">
            <span className="eyebrow block mb-1.5 tone-text">Known limitations</span>
            <ul className="flex flex-col gap-1">
              {rows.filter((r) => r.c.knownLimitations).map((r) => (
                <li key={r.c.id}>
                  <span className="text-[var(--fg)] font-medium">{r.m!.name}</span>{" "}
                  <span className="text-[var(--fg-mute)]">({r.p?.name ?? "any"})</span>: {r.c.knownLimitations}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
