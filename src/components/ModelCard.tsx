import Link from "next/link";
import type { ModelView } from "@/lib/queries";
import { AccessBadge, Caps, ConfidenceBadge, FreshnessBadge, OpenBadge, StatusIcon, StatusPill } from "./ui";
import { formatNumber } from "@/lib/format";
import { formatGeminiLifecycle, formatGeminiPricing } from "@/lib/collectors/gemini-evidence";

const GRID = "md:grid md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_minmax(0,1.5fr)_64px_64px_minmax(128px,1.35fr)] md:gap-4 md:items-center";

/** Column header for a list of ModelCard rows (md+ only). */
export function ModelListHeader() {
  return (
    <div className={`hidden ${GRID} px-4 py-2 border-b border-[var(--border-strong)] eyebrow !text-[10.5px]`}>
      <span>Model</span>
      <span>Free access</span>
      <span>Capabilities</span>
      <span className="text-right">Context</span>
      <span className="text-right">Routes</span>
      <span>Trust</span>
    </div>
  );
}

/** A list of models presented as a ruled ledger. */
export function ModelList({ models, header = true }: { models: ModelView[]; header?: boolean }) {
  return (
    <div className="sheet overflow-hidden">
      {header && <ModelListHeader />}
      <ul className="ruled">
        {models.map((m) => (
          <li key={m.id}>
            <ModelCard m={m} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One model as a ledger row. Stacks on small screens; aligns to the
 * ModelListHeader columns from md up.
 */
export function ModelCard({ m }: { m: ModelView }) {
  const accessTypes = Array.from(new Set(m.routes.map((r) => r.availability.accessType)));
  const best = m.routes[0];
  const hasFrozen = m.routes.some((r) => r.availability.collectionMode === "frozen");
  const hasSeed = m.routes.some((r) => r.availability.collectionMode === "seed");
  const hasLive = m.routes.some((r) => r.availability.collectionMode === "live");
  const geminiRoute = m.routes.find((route) => route.provider.id === "google");
  const geminiClaims = geminiRoute?.claimEvidence ?? [];
  const geminiPricingClaim = geminiClaims.find((claim) => claim.claimKey === "pricing");
  const geminiLifecycleClaim = geminiClaims.find((claim) => claim.claimKey === "lifecycle");
  const geminiObservedAt = geminiClaims.map((claim) => claim.observedAt).sort().at(-1);
  const geminiExpiresAt = geminiClaims.map((claim) => claim.expiresAt).sort()[0];
  const sambaNovaRoute = m.routes.find((route) => route.provider.id === "sambanova");
  const sambaNovaClaims = sambaNovaRoute?.claimEvidence ?? [];
  const sambaNovaCatalogClaim = sambaNovaClaims.find((claim) => claim.claimKey === "catalog_listing");
  const sambaNovaFreePlanClaim = sambaNovaClaims.find((claim) => claim.claimKey === "free_plan_inclusion");
  const sambaNovaAccountClaim = sambaNovaClaims.find((claim) => claim.claimKey === "account_eligibility");
  const sambaNovaEvidenceCurrent =
    sambaNovaClaims.length === 6 && sambaNovaClaims.every((claim) => claim.freshness === "current");

  function qualityText(): string {
    if (hasLive && (hasFrozen || hasSeed)) return "Mixed: live and non-live data";
    if (hasFrozen) return "Frozen collector fallback — not currently live-verified.";
    if (hasSeed) return "Based on demo/seed data — not live-verified.";
    return "";
  }

  const status = m.bestStatus ?? "unknown";

  return (
    <Link href={`/models/${m.id}`} className={`row-link block px-4 py-3 ${GRID}`}>
      {/* Identity */}
      <div className="min-w-0 flex items-start gap-2.5">
        <span className="mt-[6px]">
          <StatusIcon
            status={status}
            providerId={best?.availability.providerId}
            dataOrigin={best?.availability.dataOrigin}
            collectionMode={best?.availability.collectionMode}
            freshness={best?.freshness}
          />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-[14.5px] truncate">{m.name}</span>
            <OpenBadge open={m.isOpenSource} />
          </div>
          <div className="text-[12px] text-[var(--fg-dim)] truncate">
            {[m.family, m.version, best ? best.provider.name : m.providerId].filter(Boolean).join(" · ")}
          </div>
          {geminiRoute && geminiClaims.length > 0 && (
            <div className="text-[10.5px] text-[var(--fg-mute)] mt-1 leading-relaxed">
              Google evidence:{" "}
              {geminiPricingClaim
                ? `${formatGeminiPricing(geminiPricingClaim.value)} · ${geminiPricingClaim.freshness}`
                : "pricing unknown"}
              {geminiLifecycleClaim &&
                ` · ${formatGeminiLifecycle(geminiLifecycleClaim.value)} · ${geminiLifecycleClaim.freshness}`}
              {geminiObservedAt && ` · observed ${geminiObservedAt.slice(0, 10)}`}
              {geminiExpiresAt && ` · expires ${geminiExpiresAt.slice(0, 10)}`}
              {geminiClaims.length > 0 &&
                ` · sources: ${Array.from(new Set(geminiClaims.map((claim) => claim.sourceTitle).filter(Boolean))).join(", ")}`}
            </div>
          )}
          {sambaNovaRoute && (
            <div className="text-[10.5px] text-[var(--fg-mute)] mt-1 leading-relaxed">
              SambaNova evidence:{" "}
              {sambaNovaCatalogClaim?.freshness === "current" &&
              (sambaNovaCatalogClaim.value as { listed?: unknown } | null)?.listed === true
                ? "account-scoped catalog listed"
                : sambaNovaCatalogClaim
                  ? "account-scoped catalog observation expired"
                  : "account-scoped catalog not evaluated"}
              {" · "}
              {sambaNovaFreePlanClaim
                ? `published Free Tier limits (not account-specific) · ${sambaNovaFreePlanClaim.freshness}`
                : "published Free Tier limits not evaluated"}
              {" · "}
              {sambaNovaAccountClaim &&
              (sambaNovaAccountClaim.value as { status?: unknown } | null)?.status === "unknown"
                ? "account eligibility unknown"
                : "account eligibility not evaluated"}
              {" · "}
              {sambaNovaEvidenceCurrent ? "all required observations current" : "evidence stale or incomplete"}
            </div>
          )}
          {(hasFrozen || hasSeed) && <div className="text-[11px] text-[var(--fg-mute)] mt-0.5">{qualityText()}</div>}
        </div>
      </div>

      {/* Access */}
      <div className="flex flex-wrap gap-1 mt-2 md:mt-0 pl-[19px] md:pl-0">
        {accessTypes.slice(0, 3).map((a) => (
          <AccessBadge key={a} type={a} short />
        ))}
        {accessTypes.length > 3 && <span className="mono text-[11px] text-[var(--fg-mute)] self-center">+{accessTypes.length - 3}</span>}
      </div>

      {/* Capabilities */}
      <div className="mt-1.5 md:mt-0 pl-[19px] md:pl-0">
        <Caps coding={m.codingCapability} vision={m.visionSupport} reasoning={m.reasoningSupport} tools={m.toolCalling} />
      </div>

      {/* Numbers: inline on mobile, columns on md+ */}
      <div className="hidden md:block num text-[12.5px] text-right" title="Context window">
        {formatNumber(m.contextWindow)}
      </div>
      <div className="hidden md:block num text-[12.5px] text-right" title="Free access routes">
        {m.freeRouteCount}
      </div>
      <div className="md:hidden flex gap-4 mt-1.5 pl-[19px] num text-[11.5px] text-[var(--fg-dim)]">
        <span>{formatNumber(m.contextWindow)} ctx</span>
        <span>
          {m.freeRouteCount} free {m.freeRouteCount === 1 ? "route" : "routes"}
        </span>
      </div>

      {/* Trust */}
      <div className="flex flex-wrap md:flex-col gap-x-3 gap-y-0.5 mt-1.5 md:mt-0 pl-[19px] md:pl-0">
        <StatusPill
          status={status}
          showContext
          providerId={best?.availability.providerId}
          dataOrigin={best?.availability.dataOrigin}
          collectionMode={best?.availability.collectionMode}
          freshness={best?.freshness}
        />
        <FreshnessBadge tier={m.bestFreshness} showContext />
        <ConfidenceBadge
          conf={m.bestConfidence}
          showContext
          dataOrigin={best?.availability.dataOrigin}
          freshness={best?.freshness}
        />
      </div>
    </Link>
  );
}
