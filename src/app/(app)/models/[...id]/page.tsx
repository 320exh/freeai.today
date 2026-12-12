import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/JsonLd";
import { ExternalBenchmarkCitations } from "@/components/ExternalBenchmarkCitations";
import { getModelView, getAllProviders, getVerificationHistory, getCrossProviderRoutes, freeRoutePriceLabel, reportedTokenPriceLabel } from "@/lib/queries";
import { isIndexableModelView } from "@/lib/seo";
import { buildDetailSocialMetadata } from "@/lib/social";
import { buildBreadcrumbList } from "@/lib/structured-data";
import { buildFreeAccessRoutes, explainSambaNovaEvidence } from "@/lib/intelligence";
import { AccessBadge, BackLink, Caps, ConfidenceBadge, EmptyState, ExternalLink, FreshnessBadge, KV, OpenBadge, SectionHead, Signal, StatusIcon, StatusPill, CategoryBadge } from "@/components/ui";
import { SetupSnippet } from "@/components/SetupSnippet";
import { formatQuota, daysAgo, ACCESS_WHY, PAYMENT_LABELS, ACCESS_SHORT, FRESHNESS_LABELS } from "@/lib/format";
import { buildSetupSnippet } from "@/lib/setup-snippets";
import {
  getGeminiAliasArchiveForModel,
  isArchivedGoogleGeminiAliasRoute,
} from "@/lib/gemini-alias-archive";
import type { AvailabilityClaimEvidence, VerificationConfidence } from "@/lib/types";
import { formatGeminiLifecycle, formatGeminiPricing } from "@/lib/collectors/gemini-evidence";
import { CodingUseDocumentation } from "@/components/CodingUseDocumentation";

export const dynamic = "force-dynamic";

function formatEvidenceDate(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return `${new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(timestamp)} UTC`;
}

function formatEvidenceValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function modelIdFromSegments(segments: string[]): string | null {
  try {
    return segments.map((segment) => decodeURIComponent(segment)).join("/");
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string[] }> }): Promise<Metadata> {
  const { id: segments } = await params;
  const id = modelIdFromSegments(segments);
  if (id === null) return { title: "Model not found", robots: { index: false, follow: false } };
  const m = getModelView(id);
  if (!m) return { title: "Model not found", robots: { index: false, follow: false } };
  const title = `Free access to ${m.name}`;
  const archivedAlias = getGeminiAliasArchiveForModel(m.id, m.providerId);
  const description = archivedAlias
    ? archivedAlias.explanation
    : m.routes.length > 0
    ? `${m.name} has ${m.freeRouteCount} tracked free route(s) across ${m.routes.length} provider(s). Best-route freshness: ${FRESHNESS_LABELS[m.bestFreshness]}.`
    : `No free routes are currently tracked for ${m.name}.`;
  return {
    title,
    description,
    alternates: { canonical: `/models/${encodeURIComponent(id)}` },
    ...buildDetailSocialMetadata({
      title,
      description,
      path: `/models/${encodeURIComponent(id)}`,
    }),
    ...(!isIndexableModelView(m) ? { robots: { index: false, follow: false } } : {}),
  };
}

export default async function ModelPage({ params }: { params: Promise<{ id: string[] }> }) {
  const { id: segments } = await params;
  const id = modelIdFromSegments(segments);
  if (id === null) notFound();
  const m = getModelView(id);
  if (!m) notFound();

  const providers = getAllProviders();
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const crossProvider = getCrossProviderRoutes(id);
  const archivedAlias = getGeminiAliasArchiveForModel(m.id, m.providerId);
  const archivedAliasReplacementRoute = archivedAlias?.modelId === "gemini-2.5-pro"
    ? getModelView(archivedAlias.replacementModelId)?.routes.find(
        (route) =>
          route.availability.id === `${archivedAlias.replacementModelId}__google` &&
          route.provider.id === "google",
      )
    : undefined;
  const archivedAliasReplacementLink = archivedAlias
    ? archivedAliasReplacementRoute
      ? {
          href: `/models/${encodeURIComponent(archivedAlias.replacementModelId)}`,
          label: archivedAlias.replacementName,
          isExternal: false,
        }
      : {
          href: archivedAlias.replacementHref,
          label: archivedAlias.replacementLinkText,
          isExternal: archivedAlias.replacementLinkIsExternal,
        }
    : null;
  const archivedAliasRoute = archivedAlias
    ? m.archivedRoutes.find((route) => isArchivedGoogleGeminiAliasRoute(route.availability))
    : undefined;
  // Enriched per-route intelligence (quality score + evidence-based explanation).
  const routeMap = new Map(buildFreeAccessRoutes().map((r) => [r.routeId, r]));

  const historyRoutes = [...m.routes, ...m.archivedRoutes, ...m.withheldRoutes];
  const verificationHistory = historyRoutes.flatMap((r) => getVerificationHistory(r.availability.id));

  return (
    <div className="flex flex-col gap-10">
      <JsonLd
        data={buildBreadcrumbList([
          { name: "Home", path: "/" },
          { name: "Models", path: "/models" },
          { name: m.name, path: `/models/${encodeURIComponent(m.id)}` },
        ])}
      />
      <div className="flex flex-col gap-8">
        <BackLink href="/models">All models</BackLink>

        <header className="grid lg:grid-cols-[minmax(0,1fr)_300px] gap-6 pb-6 border-b border-[var(--ink)]">
          <div className="flex flex-col gap-3 min-w-0">
            <div className="eyebrow">
              {[m.family, m.version].filter(Boolean).join(" · ")}
              {m.releaseDate ? ` · released ${m.releaseDate}` : ""}
            </div>
            <div className="flex items-end gap-3 flex-wrap">
              <h1 className="display text-[32px] sm:text-[44px] break-words">{m.name}</h1>
              <span className="pb-2"><OpenBadge open={m.isOpenSource} /></span>
            </div>
            <div className="text-[14px] text-[var(--fg-dim)]">
              by{" "}
              <Link href={`/providers/${m.providerId}`} className="link">
                {providerMap.get(m.providerId)?.name ?? m.providerId}
              </Link>
            </div>
            {!archivedAlias && m.description && <p className="lede">{m.description}</p>}
            <Caps
              className="!text-[12.5px]"
              coding={m.codingCapability}
              vision={m.visionSupport}
              reasoning={m.reasoningSupport}
              tools={m.toolCalling}
              json={m.structuredOutput}
            />
            <dl className="flex flex-wrap gap-x-8 gap-y-2 mt-1">
              <div>
                <dt className="eyebrow !text-[10px]">Context</dt>
                <dd className="num text-[15px]">{m.contextWindow?.toLocaleString() ?? "—"}</dd>
              </div>
              {m.maxOutputTokens && (
                <div>
                  <dt className="eyebrow !text-[10px]">Max output</dt>
                  <dd className="num text-[15px]">{m.maxOutputTokens.toLocaleString()}</dd>
                </div>
              )}
              {m.license && (
                <div>
                  <dt className="eyebrow !text-[10px]">License</dt>
                  <dd className="text-[14px]">{m.license}</dd>
                </div>
              )}
            </dl>
            {(m.officialPageUrl || m.documentationUrl) && (
              <div className="flex items-center gap-4 text-[13px]">
                {m.officialPageUrl && <ExternalLink href={m.officialPageUrl}>Official page</ExternalLink>}
                {m.documentationUrl && <ExternalLink href={m.documentationUrl}>Docs</ExternalLink>}
              </div>
            )}
          </div>
          {archivedAlias ? (
            <aside className="sheet px-4 py-4 flex flex-col gap-3 self-start" aria-label="Archived Google route summary">
              <Signal tone="warn" strong>Archived — deprecated API alias</Signal>
              <p className="text-[12.5px] text-[var(--fg-dim)]">
                Google routes API requests to {archivedAlias.replacementName}{" "}
                (<span className="mono">{archivedAlias.replacementModelId}</span>).
              </p>
            </aside>
          ) : (
            <aside className="sheet px-4 py-2 ruled self-start" aria-label="Availability summary">
              <KV label="Best status">
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <StatusPill
                    status={m.bestStatus ?? "unknown"}
                    providerId={m.routes[0]?.availability.providerId}
                    dataOrigin={m.routes[0]?.availability.dataOrigin}
                    collectionMode={m.routes[0]?.availability.collectionMode}
                    freshness={m.routes[0]?.freshness}
                  />
                </span>
              </KV>
              <KV label="Confidence">
                <ConfidenceBadge
                  conf={m.bestConfidence}
                  dataOrigin={m.routes[0]?.availability.dataOrigin}
                  freshness={m.routes[0]?.freshness}
                />
              </KV>
              <KV label="Free routes"><span className="num text-[18px] font-medium">{m.freeRouteCount}</span></KV>
              <KV label="Harnesses"><span className="num text-[18px] font-medium">{m.harnessCount}</span></KV>
              <div className="py-2 text-[11.5px] text-[var(--fg-mute)] num">Last verified {daysAgo(m.routes[0]?.availability.lastVerifiedAt)}</div>
            </aside>
          )}
        </header>
      </div>

      <ExternalBenchmarkCitations modelId={m.id} />

      <section className="flex flex-col gap-3">
        {archivedAlias ? (
          <>
            <SectionHead
              title={m.routes.length > 0 ? "Other current free routes" : "Archived Google API alias"}
              count={m.routes.length || 1}
            />
            <div className="sheet p-4 flex flex-col gap-3">
              <Signal tone="warn" strong>Archived — deprecated API alias</Signal>
              <p className="text-[13px] text-[var(--fg-dim)] leading-relaxed">
                {archivedAlias.explanation}
              </p>
              {archivedAliasReplacementLink?.isExternal ? (
                <ExternalLink href={archivedAliasReplacementLink.href}>
                  {archivedAliasReplacementLink.label}
                </ExternalLink>
              ) : (
                <Link
                  href={archivedAliasReplacementLink?.href ?? archivedAlias.replacementHref}
                  className="link w-fit"
                >
                  {archivedAliasReplacementLink?.label ?? archivedAlias.replacementLinkText}
                </Link>
              )}
              {archivedAliasRoute && archivedAliasRoute.claimEvidence.length > 0 && (
                <div className="border-t border-dashed border-[var(--border)] pt-3">
                  <h2 className="eyebrow mb-2">Preserved Google source evidence</h2>
                  <ul className="flex flex-col gap-2 text-[12px]">
                    {archivedAliasRoute.claimEvidence.map((observation) => (
                      <li key={observation.claimKey} className="flex flex-col gap-0.5">
                        <span className="font-medium">
                          {observation.claimKey.replaceAll("_", " ")} · {observation.freshness}
                        </span>
                        <code className="mono break-all text-[var(--fg-dim)]">
                          {formatEvidenceValue(observation.value)}
                        </code>
                        <a
                          href={observation.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="link break-all"
                        >
                          {observation.sourceTitle ?? observation.sourceUrl}
                        </a>
                        <span className="text-[var(--fg-mute)]">
                          Observed {formatEvidenceDate(observation.observedAt)} · Expires {formatEvidenceDate(observation.expiresAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </>
        ) : (
          <SectionHead title="Where can I use this for free?" count={m.routes.length} />
        )}
        {m.routes.length === 0 ? (
          archivedAlias ? null : <EmptyState>No currently-free routes tracked for this model.</EmptyState>
        ) : (
          <ol className="sheet ruled overflow-hidden">
            {m.routes.map(({ availability: a, provider: p, freshness, sources, claimEvidence }) => {
              const enriched = routeMap.get(a.id);
              const reportedPrices = reportedTokenPriceLabel(
                a.inputPricePerMillion,
                a.outputPricePerMillion,
              );
              const openRouterFreeLimitsLink =
                p.id === "openrouter" &&
                a.accessType === "free_through_aggregator" &&
                a.modelId.endsWith(":free")
                  ? {
                      href: "/providers/openrouter#openrouter-free-request-limits",
                      label: "See OpenRouter’s shared free request limits",
                    }
                  : undefined;
              const sambaNovaClaimLabels = [
                ["catalog_listing", "Account-scoped catalog listing"],
                ["free_plan_inclusion", "Published Free Tier inclusion and limits"],
                ["preview_restriction", "Preview / evaluation restriction"],
                ["capacity_restriction", "Capacity / removal notice"],
                ["account_eligibility", "Configured-account Free Tier eligibility"],
                ["pricing", "Per-token pricing"],
              ] as const;
              const missingSambaNovaClaims =
                p.id === "sambanova"
                  ? sambaNovaClaimLabels.filter(
                      ([claimKey]) => !claimEvidence.some((claim) => claim.claimKey === claimKey),
                    )
                  : [];
              return (
                <li key={a.id} className="px-4 sm:px-5 py-4 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-x-4 gap-y-2 flex-wrap">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="mt-[7px]">
                        <StatusIcon
                          status={a.status}
                          providerId={a.providerId}
                          dataOrigin={a.dataOrigin}
                          collectionMode={a.collectionMode}
                          freshness={freshness}
                        />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-x-3 gap-y-1 flex-wrap">
                          <Link href={`/providers/${p.id}`} className="font-semibold text-[16px] link-quiet">{p.name}</Link>
                          <CategoryBadge category={p.category} />
                        </div>
                        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-1.5">
                          <AccessBadge type={a.accessType} />
                          <StatusPill
                            status={a.status}
                            providerId={a.providerId}
                            dataOrigin={a.dataOrigin}
                            collectionMode={a.collectionMode}
                            freshness={freshness}
                          />
                          <FreshnessBadge tier={freshness} />
                          <ConfidenceBadge
                            conf={a.verificationConfidence}
                            dataOrigin={a.dataOrigin}
                            freshness={freshness}
                          />
                          <span className="num text-[11.5px] text-[var(--fg-mute)]">verified {daysAgo(a.lastVerifiedAt)}</span>
                        </div>
                      </div>
                    </div>
                    {enriched && (
                      <div className="shrink-0 pl-[19px] sm:pl-0 flex items-baseline gap-2 sm:block sm:text-right" title="Access Quality Score">
                        <div className="num text-[22px] leading-none font-medium">{enriched.qualityScore.total}</div>
                        <div className="eyebrow !text-[10px] sm:mt-1">Quality</div>
                      </div>
                    )}
                  </div>

                  <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-3 pl-[19px] pt-3 border-t border-dashed border-[var(--border)]">
                    <Field
                      label="Free quota"
                      value={
                        p.id === "sambanova" && a.dataOrigin !== "production"
                          ? "Account-specific quota unknown"
                          : formatQuota(a)
                      }
                      warn={p.id === "sambanova" && a.dataOrigin !== "production"}
                      link={openRouterFreeLimitsLink}
                    />
                    <Field
                      label="Rate limit"
                      value={
                        p.id === "sambanova" && a.dataOrigin !== "production"
                          ? "Published plan limits below; account-specific limits unknown"
                          : a.rateLimitRpm
                            ? `${a.rateLimitRpm}/min`
                            : a.rateLimitTpm
                              ? `${a.rateLimitTpm.toLocaleString()}/min tok`
                              : "—"
                      }
                      warn={p.id === "sambanova" && a.dataOrigin !== "production"}
                    />
                    <Field
                      label="Payment"
                      value={a.paymentRequirementKnown ? (a.requiresPaymentMethod ? "Required" : "No card required") : "Unknown (not confirmed)"}
                      warn={!a.paymentRequirementKnown}
                      note={
                        openRouterFreeLimitsLink
                          ? "OpenRouter documents that its base free allowance requires no credit purchase."
                          : undefined
                      }
                      link={openRouterFreeLimitsLink}
                    />
                    <Field label="Access" value={[a.requiresApiKey ? "API key" : "No key", a.requiresSignup ? "Signup" : "No signup"].join(" · ")} />
                    {a.apiFormat && <Field label="API format" value={a.apiFormat} />}
                    {reportedPrices && <Field label="Reported token prices" value={reportedPrices} />}
                    {a.expiresAt && <Field label="Free until" value={a.expiresAt} />}
                    {a.dataOrigin && <Field label="Data origin" value={a.dataOrigin === "seed" ? "Demo seed" : a.dataOrigin === "production" ? "Verified" : a.dataOrigin === "user_report" ? "User report" : "Live collector"} />}
                  </dl>

                  <div className="pl-[19px]">
                    <CodingUseDocumentation availabilityId={a.id} />
                  </div>

                  {p.id === "groq" &&
                    (a.dailyLimit != null ||
                      a.freeQuotaValue != null ||
                      a.rateLimitRpm != null ||
                      a.rateLimitTpm != null) && (
                      <p
                        id="groq-route-limit-context"
                        className="pl-[19px] text-[11.5px] text-[var(--fg-dim)] leading-relaxed"
                      >
                        Published Free Plan limits vary by model. See Groq’s{" "}
                        <ExternalLink href="https://console.groq.com/docs/rate-limits">
                          official rate-limit table
                        </ExternalLink>
                        ; your organization’s actual limits are shown in the{" "}
                        <ExternalLink href="https://console.groq.com/settings/limits">
                          Groq Console
                        </ExternalLink>
                        .
                      </p>
                    )}

                  <div className="pl-[19px] flex flex-col gap-2">
                    {(claimEvidence.length > 0 || p.id === "sambanova") && (
                      <div className="notice flex flex-col gap-2" data-tone={freshness === "likely" ? "info" : "warn"}>
                        <div className="flex items-center gap-2 flex-wrap">
                          <Signal tone="info">Automated source observation</Signal>
                          <span className="text-[11.5px] text-[var(--fg-mute)]">
                            Collector evidence; not human/admin review.
                          </span>
                        </div>
                        <ul className="flex flex-col gap-2 text-[12px]">
                          {claimEvidence.map((observation: AvailabilityClaimEvidence) => {
                            const value =
                              observation.value && typeof observation.value === "object"
                                ? (observation.value as Record<string, unknown>)
                                : {};
                            const exactModelId =
                              typeof value.exactModelId === "string" ? value.exactModelId : a.modelId;
                            const exactModelLabel = p.id === "openrouter"
                              ? "Exact OpenRouter model ID"
                              : p.id === "google"
                                ? "Exact Gemini model ID"
                              : "Exact provider model ID";
                            const reportedPrices =
                              value.reportedPrices && typeof value.reportedPrices === "object"
                                ? JSON.stringify(value.reportedPrices)
                                : null;
                            const rateLimits =
                              value.rateLimits && typeof value.rateLimits === "object"
                                ? (value.rateLimits as Record<string, unknown>)
                                : null;
                            const claimLabel =
                              observation.claimKey === "catalog_listing"
                                ? p.id === "sambanova"
                                  ? "Account-scoped catalog listing"
                                  : "Catalog listing"
                                : observation.claimKey === "free_plan_inclusion"
                                  ? p.id === "sambanova"
                                    ? "Published Free Tier inclusion and limits"
                                    : "Free Plan inclusion"
                                  : observation.claimKey === "lifecycle"
                                    ? "Lifecycle"
                                    : observation.claimKey === "preview_restriction"
                                      ? "Preview / evaluation restriction"
                                      : observation.claimKey === "capacity_restriction"
                                        ? "Capacity / removal notice"
                                        : observation.claimKey === "account_eligibility"
                                          ? "Configured-account Free Tier eligibility"
                                          : observation.claimKey === "pricing"
                                            ? p.id === "sambanova"
                                              ? "Per-token pricing"
                                              : "Published pricing"
                                            : "Source observation";
                            return (
                              <li key={observation.claimKey} className="flex flex-col gap-0.5">
                                <div className="font-medium">
                                  {claimLabel} ·{" "}
                                  {observation.freshness === "current" ? "current" : "expired"}
                                </div>
                                <div>
                                  {p.id === "sambanova" && observation.claimKey === "catalog_listing"
                                    ? "Configured API-key catalog model ID"
                                    : exactModelLabel}
                                  : <span className="mono break-all">{exactModelId}</span>
                                  {observation.claimKey === "catalog_listing" && (
                                    <>
                                      {" · "}
                                      {value.active === true
                                        ? "active"
                                        : value.active === false
                                          ? "inactive"
                                          : value.listed === true
                                            ? "listed"
                                            : "not listed"}
                                      {p.id === "sambanova" && " · account-scoped; no account details disclosed"}
                                      {p.id === "google" &&
                                        ` · public docs ${value.publicDocsMentioned === true ? "mention this ID" : "do not mention this ID"}`}
                                    </>
                                  )}
                                  {observation.claimKey === "free_plan_inclusion" &&
                                    ` · ${value.included === true ? "included" : "not included (not classified as paid)"}`}
                                </div>
                                {observation.claimKey === "free_plan_inclusion" && rateLimits && (
                                  <div className="text-[var(--fg-dim)]">
                                    {p.id === "sambanova"
                                      ? "Published Free Tier limits (not account-specific): "
                                      : "Published limits: "}
                                    {[
                                      rateLimits.rpm != null ? `${rateLimits.rpm} RPM` : null,
                                      rateLimits.tpm != null ? `${rateLimits.tpm} TPM` : null,
                                      rateLimits.rpd != null ? `${rateLimits.rpd} RPD` : null,
                                      rateLimits.tpd != null ? `${Number(rateLimits.tpd).toLocaleString()} TPD (${String(rateLimits.tpdUnit ?? "tokens/day")})` : null,
                                    ].filter(Boolean).join(" · ") || "not specified"}
                                  </div>
                                )}
                                {p.id === "sambanova" && observation.claimKey === "preview_restriction" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {value.status === "confirmed"
                                      ? "Preview; for evaluation/developer experimentation only; not for production."
                                      : "Unknown: the checked source did not establish this restriction for the exact model ID."}
                                  </div>
                                )}
                                {p.id === "sambanova" && observation.claimKey === "capacity_restriction" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {value.status === "confirmed"
                                      ? "Limited capacity; may be removed at short notice."
                                      : "Unknown: the checked source did not establish this restriction for the exact model ID."}
                                  </div>
                                )}
                                {p.id === "sambanova" && observation.claimKey === "account_eligibility" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {value.status === "unknown" && value.evaluation === "checked"
                                      ? "Unknown (checked): the catalog does not expose account tier or linked-payment status."
                                      : "Not evaluated."}
                                  </div>
                                )}
                                {p.id === "sambanova" && observation.claimKey === "pricing" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {value.classification === "unknown" && value.evaluation === "checked"
                                      ? "Per-token pricing remains unknown in the checked limits source; limits are not prices."
                                      : "Not evaluated."}
                                  </div>
                                )}
                                {observation.claimKey === "pricing" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {p.id === "google"
                                      ? formatGeminiPricing(value)
                                      : `Classification: ${typeof value.classification === "string" ? value.classification : "unknown"}`}
                                    {p.id === "google" && (
                                      <>
                                        {typeof value.pricingModelId === "string" &&
                                          ` · Price basis ID: ${value.pricingModelId}`}
                                        {typeof value.input === "string" && ` · Input: ${value.input}`}
                                        {typeof value.output === "string" && ` · Output: ${value.output}`}
                                      </>
                                    )}
                                    {p.id !== "google" && reportedPrices ? ` · Reported prices: ${reportedPrices}` : ""}
                                  </div>
                                )}
                                {observation.claimKey === "lifecycle" && (
                                  <div className="text-[var(--fg-dim)]">
                                    {formatGeminiLifecycle(value)}
                                    {typeof value.shutdownDate === "string" &&
                                      value.status !== "scheduled_shutdown" &&
                                      ` · ${value.status === "deprecated_alias" ? "Published lifecycle date" : "Shutdown date"}: ${value.shutdownDate}`}
                                    {typeof value.accessRestriction === "string" && ` · ${value.accessRestriction}`}
                                  </div>
                                )}
                                <div>
                                  Source:{" "}
                                  <a href={observation.sourceUrl} target="_blank" rel="noreferrer" className="link break-all">
                                    {observation.sourceTitle ?? observation.sourceUrl}
                                  </a>
                                </div>
                                <div className="text-[var(--fg-mute)]">
                                  Observed {formatEvidenceDate(observation.observedAt)} · Expires {formatEvidenceDate(observation.expiresAt)}
                                </div>
                              </li>
                            );
                          })}
                          {missingSambaNovaClaims.map(([claimKey, label]) => (
                            <li key={claimKey} className="flex flex-col gap-0.5">
                              <div className="font-medium">{label} · not evaluated</div>
                              <div className="text-[var(--fg-dim)]">
                                No observation is available; this claim is not treated as confirmed.
                              </div>
                            </li>
                          ))}
                        </ul>
                        <p className="text-[11.5px] leading-relaxed">
                          {p.id === "google"
                            ? "Published Free tier pricing, a public lifecycle notice, and an exact-ID API catalog listing are separate observations. None establishes this project's eligibility, billing state, quota, or successful inference."
                            : p.id === "sambanova"
                              ? "The catalog observation is account-scoped, but no account details are shown. Published limits apply to the documented Free Tier and are not this account's quota. Account tier, linked-payment status, per-token pricing, and successful inference are not established by these observations."
                            : "Catalog and plan/pricing observations do not establish inference success, uptime, account-specific eligibility, payment requirements, or billing state. Published limits may not match account-specific limits."}
                        </p>
                      </div>
                    )}
                    {p.id !== "sambanova" && a.isActive && a.dataOrigin === "live_collector" && !a.freeQuotaValue && !a.dailyLimit && !a.monthlyLimit && !a.rateLimitRpm && !a.rateLimitTpm && (
                      <div className="notice text-[12.5px]" data-tone="warn">
                        Free inference pricing; usage limits (rate / request / token caps) are <strong>not specified by the source</strong>. This is not unlimited access.
                      </div>
                    )}
                    <p className="text-[12.5px] text-[var(--fg-dim)] leading-relaxed">
                      <span className="eyebrow !text-[10px] mr-1.5">Why free</span>
                      {p.id === "sambanova"
                        ? enriched?.explanation ?? explainSambaNovaEvidence(a.modelId, claimEvidence)
                        : enriched
                          ? enriched.explanation
                          : ACCESS_WHY[a.accessType]}
                    </p>
                    {enriched && enriched.qualityScore.unknownFlags.length > 0 && (
                      <div className="text-[11.5px] tone-text" data-tone="alert">Uncertainty: {enriched.qualityScore.unknownFlags.join(", ")}</div>
                    )}
                    {a.verificationNotes && (
                      <div className="text-[12.5px] text-[var(--fg-dim)] italic">Note: {a.verificationNotes}</div>
                    )}
                    <div className="flex flex-col gap-1">
                      <span className="eyebrow !text-[10px]">Sources {sources.length > 0 ? `(${sources.length})` : ""}</span>
                      {sources.length > 0 ? (
                        <ul className="flex flex-col gap-1 text-[12.5px]">
                          {a.sourceUrl && (
                            <li>
                              <a href={a.sourceUrl} target="_blank" rel="noreferrer" className="link font-medium break-all">
                                {a.sourceTitle ?? a.sourceUrl} <span aria-hidden>↗</span>
                              </a>{" "}
                              <span className="text-[var(--fg-mute)]">(model-specific)</span>
                            </li>
                          )}
                          {sources.map((s) => (
                            <li key={s.id}>
                              <a href={s.url} target="_blank" rel="noreferrer" className="text-[var(--fg-dim)] hover:text-[var(--fg)] link-quiet break-all">
                                {s.title ?? s.url} <span aria-hidden>↗</span>
                              </a>
                              {s.isVerified && (
                                <span className="ml-1.5">
                                  <Signal tone={a.dataOrigin === "live_collector" ? "info" : "ok"}>
                                    {a.dataOrigin === "live_collector" ? "Official source" : "Verified source"}
                                  </Signal>
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : a.sourceUrl ? (
                        <a href={a.sourceUrl} target="_blank" rel="noreferrer" className="link text-[12.5px] w-fit break-all">
                          {a.sourceTitle ?? a.sourceUrl} <span aria-hidden>↗</span>
                        </a>
                      ) : (
                        <span className="text-[12.5px] tone-text" data-tone="warn">No source linked — treat as unverified.</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {m.withheldRoutes.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionHead
            title="Free access not confirmed"
            count={m.withheldRoutes.length}
            desc="Current evidence does not support presenting these as confirmed free routes. Unknown does not mean paid or unavailable."
          />
          <ul className="sheet ruled overflow-hidden">
            {m.withheldRoutes.map(({ availability: a, provider: p, claimEvidence }) => (
              <li key={a.id} className="px-4 sm:px-5 py-4 flex flex-col gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <StatusPill status="unknown" providerId={p.id} />
                  <span className="font-semibold">{p.name}</span>
                  <span className="mono text-[12px] break-all">{a.modelId}</span>
                </div>
                <p className="text-[12.5px] text-[var(--fg-dim)]">
                  {a.verificationNotes ?? "Current free access could not be confirmed."}
                </p>
                <ul className="flex flex-col gap-1 text-[12px]">
                  {claimEvidence.map((observation: AvailabilityClaimEvidence) => {
                    const value =
                      observation.value && typeof observation.value === "object"
                        ? (observation.value as Record<string, unknown>)
                        : {};
                    const claimLabel = observation.claimKey === "catalog_listing"
                      ? "Catalog listing"
                      : observation.claimKey === "free_plan_inclusion"
                        ? "Free Plan inclusion"
                        : observation.claimKey === "lifecycle"
                          ? "Lifecycle"
                          : "Published pricing";
                    const claimValue = observation.claimKey === "catalog_listing"
                      ? value.active === true
                        ? "active"
                        : value.listed === true
                          ? "listed"
                          : p.id === "google"
                            ? "not listed (not proof of unavailability)"
                            : "not listed"
                      : observation.claimKey === "free_plan_inclusion"
                        ? value.included === true ? "included" : "not included"
                        : observation.claimKey === "lifecycle"
                          ? formatGeminiLifecycle(value)
                          : p.id === "google"
                            ? formatGeminiPricing(value)
                            : "not included";
                    return (
                      <li key={observation.claimKey} className="flex flex-col gap-0.5">
                        {claimLabel}: {claimValue} · {observation.freshness === "current" ? "current observation" : "expired observation"}
                        <a href={observation.sourceUrl} target="_blank" rel="noreferrer" className="link">
                          {observation.sourceTitle ?? observation.sourceUrl}
                        </a>
                        <span className="text-[var(--fg-mute)]">
                          Observed {formatEvidenceDate(observation.observedAt)} · Expires {formatEvidenceDate(observation.expiresAt)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-[11.5px] text-[var(--fg-mute)]">
                  Published pricing is not project eligibility; no inference probe or billing-state check was performed.
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {crossProvider.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionHead
            title="Consolidated free-access routes"
            count={crossProvider.length}
            desc={
              <>
                The same underlying model can be reached through several free routes — direct vendor API (
                <span className="mono text-[11px]">{ACCESS_SHORT.direct_api}</span>), aggregators (
                <span className="mono text-[11px]">{ACCESS_SHORT.free_through_aggregator}</span>), harnesses, or local runtimes.
                Select a route to jump to its dedicated model page.
              </>
            }
          />
          <div className="sheet table-wrap scrollbar-thin">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Provider</th>
                  <th>Access</th>
                  <th>Free pricing</th>
                  <th>Free quota</th>
                  <th>Rate / token limit</th>
                  <th>Payment</th>
                  <th>API key</th>
                  <th>Harnesses</th>
                  <th>Geo</th>
                  <th>Freshness</th>
                  <th>Confidence</th>
                </tr>
              </thead>
              <tbody>
                {crossProvider.map((r) => {
                  const e = routeMap.get(r.availabilityId);
                  return (
                    <tr key={r.availabilityId}>
                      <td className="min-w-[160px]">
                        <Link href={`/models/${r.modelId}`} className="link">{r.modelName}</Link>
                      </td>
                      <td className="min-w-[130px]">
                        <Link href={`/providers/${r.providerId}`} className="link">{r.providerName}</Link>
                        <div className="mono text-[10.5px] text-[var(--fg-mute)] uppercase">{r.providerCategory}</div>
                      </td>
                      <td><AccessBadge type={r.accessType} short /></td>
                      <td className="num text-[12.5px] whitespace-nowrap">
                        {r.providerId === "sambanova" &&
                        r.inputPricePerMillion == null &&
                        r.outputPricePerMillion == null
                          ? "Unknown"
                          : freeRoutePriceLabel(
                              r.accessType,
                              r.inputPricePerMillion,
                              r.outputPricePerMillion,
                            )}
                      </td>
                      <td className="num text-[12.5px] min-w-[150px]">{e?.freeQuotaText ?? "—"}</td>
                      <td className="num text-[12.5px] whitespace-nowrap">
                        {r.rateLimitRpm ? `${r.rateLimitRpm}/min` : r.rateLimitTpm ? `${r.rateLimitTpm.toLocaleString()}/min tok` : r.dailyLimit ? `${r.dailyLimit}/day` : "Unknown"}
                      </td>
                      <td className={`min-w-[130px] ${e?.paymentRequirement === "unknown" ? "tone-text" : ""}`} data-tone={e?.paymentRequirement === "unknown" ? "warn" : undefined}>
                        {e ? PAYMENT_LABELS[e.paymentRequirement] : (r.requiresPaymentMethod ? "Required" : "No card")}
                      </td>
                      <td className="whitespace-nowrap">{r.requiresApiKey ? "Required" : "No key"}</td>
                      <td className="text-[var(--fg-dim)] min-w-[170px]">{e?.harnessCompatible.length ? e.harnessCompatible.join(", ") : "Unknown"}</td>
                      <td className="text-[var(--fg-dim)]">{e ? (e.geoRestrictionsKnown ? (e.geographicRestrictions.length ? e.geographicRestrictions.join(", ") : "Worldwide") : "Unknown") : "Unknown"}</td>
                      <td>{e ? <FreshnessBadge tier={e.freshness} /> : "—"}</td>
                      <td><ConfidenceBadge conf={r.verificationConfidence as VerificationConfidence} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <SectionHead
          title="Coding-harness compatibility"
          count={m.harnessCompat.length}
          desc="Setup references use recorded route values only; unknown fields should be checked against the linked source and harness documentation."
        />
        {m.harnessCompat.length === 0 ? (
          <EmptyState>No harness compatibility recorded yet.</EmptyState>
        ) : (
          <div className="sheet table-wrap scrollbar-thin">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Harness</th>
                  <th>Provider</th>
                  <th>Auth</th>
                  <th>Free</th>
                  <th>Custom EP</th>
                  <th>OpenRouter</th>
                  <th>Setup reference</th>
                </tr>
              </thead>
              <tbody>
                {m.harnessCompat.map((c) => {
                  const routeMatches = c.providerId
                    ? m.routes.filter((route) => route.availability.providerId === c.providerId)
                    : [];
                  const route = routeMatches.length === 1 ? routeMatches[0].availability : null;
                  const snippet = buildSetupSnippet({
                    apiFormat: route?.apiFormat,
                    endpoint: route?.customEndpointUrl,
                    modelId: c.modelId,
                    authMethod: c.authMethod,
                    requiresApiKey: c.requiresApiKey,
                  });
                  const sourceUrl = c.sourceUrl ?? route?.sourceUrl ?? null;

                  return (
                    <tr key={c.id}>
                      <td><Link href={`/harnesses/${c.harnessId}`} className="link">{c.harnessId}</Link></td>
                      <td className="text-[var(--fg-dim)]">{c.providerId ? providerMap.get(c.providerId)?.name ?? c.providerId : "any"}</td>
                      <td>{c.requiresApiKey ? "API key" : "None"}</td>
                      <td>{c.freeStatus === "free" ? <Signal tone="ok" strong>Free</Signal> : <span className="text-[var(--fg-dim)]">{c.freeStatus ?? "—"}</span>}</td>
                      <td className="mono">{c.worksWithCustomEndpoint ? "✓" : "—"}</td>
                      <td className="mono">{c.worksWithOpenrouter ? "✓" : "—"}</td>
                      <td className="min-w-[270px]">
                        <div className="flex flex-col items-start gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <ConfidenceBadge conf={c.verificationConfidence} />
                            {sourceUrl
                              ? <ExternalLink href={sourceUrl}>Evidence</ExternalLink>
                              : <span className="text-[11px] text-[var(--fg-mute)]">No source linked</span>}
                          </div>
                          <SetupSnippet label={c.harnessId} snippet={snippet} />
                        </div>
                      </td>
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
          <SectionHead title="Sources" count={m.sources.length} />
          {m.sources.length === 0 ? (
            <EmptyState>No dedicated sources linked to this model.</EmptyState>
          ) : (
            <ul className="ruled">
              {m.sources.map((s) => (
                <li key={s.id}>
                  <a href={s.url} target="_blank" rel="noreferrer" className="row-link block py-2.5 px-1">
                    <span className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-[13.5px] break-words">{s.title ?? s.url} <span aria-hidden className="text-[var(--fg-mute)]">↗</span></span>
                      {s.isVerified && <Signal tone="ok" strong>Verified</Signal>}
                    </span>
                    {s.claimSupported && <span className="block text-[12.5px] text-[var(--fg-dim)] mt-0.5">{s.claimSupported}</span>}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="flex flex-col gap-3">
          <SectionHead
            title="Historical free-access audit"
            count={m.changes.length}
            desc="Dated prior changes and notes are preserved for audit purposes; they are historical records, not current evidence of plan limits or configured-account access."
          />
          {m.changes.length === 0 ? (
            <EmptyState>No recorded changes for this model.</EmptyState>
          ) : (
            <ul className="ruled">
              {m.changes.map((c) => (
                <li key={c.id} className="py-2.5 px-1">
                  <div className="flex items-center gap-2 text-[13px]">
                    <span className="mono text-[12px]">{c.fieldChanged}</span>
                    <span className="num text-[var(--fg-mute)] ml-auto text-[11px]">
                      Historical · recorded {formatEvidenceDate(c.detectedAt)}
                    </span>
                  </div>
                  {c.notes && <div className="text-[12.5px] text-[var(--fg-dim)] mt-0.5">{c.notes}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="flex flex-col gap-3">
        <SectionHead title="Verification history" count={verificationHistory.length} />
        {verificationHistory.length === 0 ? (
          <EmptyState>No verification events recorded yet for this model&apos;s routes.</EmptyState>
        ) : (
          <ul className="ruled">
            {verificationHistory.map((h) => (
              <li key={h.id} className="py-2.5 px-1">
                <div className="flex items-center gap-x-3 gap-y-1 text-[13px] flex-wrap">
                  <span className="num text-[12px] w-20 shrink-0">{daysAgo(h.verifiedAt)}</span>
                  <span className="mono text-[12px] text-[var(--fg-dim)]">
                    {h.previousConfidence ?? "?"} → <span className="text-[var(--fg)]">{h.newConfidence}</span>
                    {" · "}
                    {h.previousStatus ?? "?"} → <span className="text-[var(--fg)]">{h.newStatus}</span>
                  </span>
                  {h.verifiedBy && <span className="text-[12px] text-[var(--fg-mute)]">by {h.verifiedBy}</span>}
                </div>
                {h.notes && <div className="text-[12.5px] text-[var(--fg-dim)] mt-0.5 sm:pl-[92px]">{h.notes}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Field({
  label,
  value,
  warn,
  note,
  link,
}: {
  label: string;
  value: string;
  warn?: boolean;
  note?: string;
  link?: { href: string; label: string };
}) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className={`text-[12.5px] break-words ${warn ? "tone-text" : "text-[var(--fg)]"}`} data-tone={warn ? "warn" : undefined}>
        {value}
        {note ? (
          <span className="block mt-1 text-[var(--fg-dim)]">
            {note}
            {link && (
              <>
                {" "}
                <Link href={link.href} className="link">{link.label}</Link>
              </>
            )}
          </span>
        ) : link && (
          <>
            {" "}
            <Link href={link.href} className="link">{link.label}</Link>
          </>
        )}
      </dd>
    </div>
  );
}
