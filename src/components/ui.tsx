import Link from "next/link";
import {
  ACCESS_LABELS,
  ACCESS_SHORT,
  STATUS_LABELS,
  CATEGORY_LABELS,
  CONF_LABELS,
  FRESHNESS_LABELS,
} from "@/lib/format";
import type {
  AccessType,
  AvailabilityStatus,
  ProviderCategory,
  VerificationConfidence,
  FreshnessTier,
  DataOrigin,
  CollectionMode,
} from "@/lib/types";

/* ------------------------------------------------------------------ */
/* Tone mapping: every status-like value resolves to one semantic tone */
/* ------------------------------------------------------------------ */

export type Tone =
  | "ok"
  | "info"
  | "warn"
  | "alert"
  | "bad"
  | "neutral"
  | "plum"
  | "teal"
  | "olive"
  | "steel"
  | "seed";

export const ACCESS_TONE: Record<AccessType, Tone> = {
  completely_free: "ok",
  free_tier: "info",
  free_credits: "plum",
  free_with_limits: "warn",
  free_through_aggregator: "teal",
  direct_api: "steel",
  free_through_harness: "ok",
  free_local: "olive",
  temporarily_free: "alert",
  community_unofficial: "neutral",
};

export const STATUS_TONE: Record<AvailabilityStatus, Tone> = {
  available: "ok",
  limited: "warn",
  degraded: "alert",
  unavailable: "bad",
  temporarily_free: "info",
  unknown: "neutral",
};

export const CONF_TONE: Record<VerificationConfidence, Tone> = {
  verified: "ok",
  likely: "info",
  unverified: "warn",
  stale: "neutral",
};

export const FRESHNESS_TONE: Record<FreshnessTier, Tone> = {
  live_verified: "ok",
  likely: "info",
  unverified: "warn",
  seed_demo: "seed",
  stale: "alert",
  expired: "bad",
  unavailable: "neutral",
};

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

export function Tag({ tone = "neutral", title, children }: { tone?: Tone; title?: string; children: React.ReactNode }) {
  return (
    <span className="tag" data-tone={tone} title={title}>
      {children}
    </span>
  );
}

export function Signal({
  tone = "neutral",
  title,
  strong = false,
  children,
}: {
  tone?: Tone;
  title?: string;
  strong?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span className={`signal ${strong ? "signal-strong" : ""}`} data-tone={tone} title={title}>
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Domain badges (exported names preserved)                            */
/* ------------------------------------------------------------------ */

export function AccessBadge({ type, short = false }: { type: AccessType; short?: boolean }) {
  const label = short ? ACCESS_SHORT[type] : ACCESS_LABELS[type];
  return (
    <Tag tone={ACCESS_TONE[type] ?? "neutral"} title={ACCESS_LABELS[type]}>
      {label}
    </Tag>
  );
}

interface StatusEvidenceContext {
  providerId?: string;
  dataOrigin?: DataOrigin;
  collectionMode?: CollectionMode;
  freshness?: FreshnessTier;
}

function statusPresentation(status: AvailabilityStatus, context: StatusEvidenceContext = {}) {
  const currentObservation = ["likely", "live_verified"].includes(context.freshness ?? "");
  const liveCollectorData =
    (context.dataOrigin === "live_collector" || context.dataOrigin === "production") &&
    context.collectionMode === "live";

  if (
    status === "available" &&
    context.providerId === "groq" &&
    liveCollectorData
  ) {
    if (!currentObservation) {
      return {
        label: "Last listed",
        tone: "warn" as Tone,
        title: "One or both exact-ID observations for Groq catalog activity and Free Plan inclusion are missing, expired, or do not confirm this route. Current free access is unknown.",
      };
    }
    return {
      label: "Listed",
      tone: "info" as Tone,
      title: "This exact model ID is listed in Groq's active catalog and Free Plan table. Inference success, account-specific eligibility, and payment requirements were not checked.",
    };
  }
  if (
    status === "available" &&
    context.providerId === "google" &&
    context.dataOrigin === "live_collector" &&
    context.collectionMode === "live"
  ) {
    if (!currentObservation) {
      return {
        label: "Last listed",
        tone: "warn" as Tone,
        title: "The exact-ID Google catalog, pricing, or lifecycle observations are missing, expired, or incomplete. Current free access and inference availability are unknown.",
      };
    }
    return {
      label: "Listed",
      tone: "info" as Tone,
      title: "Current published free-tier pricing and serving evidence were recorded for this exact ID. Project eligibility, billing, quota, and successful inference were not checked.",
    };
  }
  if (
    status === "available" &&
    context.providerId === "openrouter" &&
    context.dataOrigin === "live_collector" &&
    context.collectionMode === "live"
  ) {
    if (context.freshness !== "likely") {
      return {
        label: "Last listed",
        tone: "warn" as Tone,
        title: "The OpenRouter catalog observation is missing or expired; this does not establish current listing, inference success, or uptime.",
      };
    }
    return {
      label: "Listed",
      tone: "info" as Tone,
      title: "Listed by OpenRouter's public catalog; inference success, uptime, and account-specific eligibility were not checked.",
    };
  }
  if (
    status === "available" &&
    context.providerId === "sambanova" &&
    liveCollectorData
  ) {
    if (!currentObservation) {
      return {
        label: "Last listed",
        tone: "warn" as Tone,
        title: "One or more exact-ID account-catalog, published Free Tier, Preview, capacity, eligibility, or pricing observations are missing or expired. Current listing is unknown.",
      };
    }
    return {
      label: "Listed",
      tone: "info" as Tone,
      title: "This exact model ID is listed in the configured-account catalog and published Free Tier table. Listing does not establish successful inference, account-tier eligibility, actual quota, or per-token pricing.",
    };
  }
  return {
    label: STATUS_LABELS[status],
    tone: STATUS_TONE[status] ?? "neutral",
    title: `Status: ${STATUS_LABELS[status]}`,
  };
}

export function StatusPill({
  status,
  showContext = false,
  providerId,
  dataOrigin,
  collectionMode,
  freshness,
}: { status: AvailabilityStatus; showContext?: boolean } & StatusEvidenceContext) {
  const presentation = statusPresentation(status, { providerId, dataOrigin, collectionMode, freshness });
  return (
    <Signal tone={presentation.tone} strong title={presentation.title}>
      {showContext ? (
        <>
          <span className="text-[10px] font-normal uppercase tracking-[0.04em] text-[var(--fg-mute)]">Status:</span>
          {presentation.label}
        </>
      ) : presentation.label}
    </Signal>
  );
}

/** Compact status marker (square) with an accessible label. */
export function StatusIcon({ status, providerId, dataOrigin, collectionMode, freshness }: {
  status: AvailabilityStatus;
} & StatusEvidenceContext) {
  const presentation = statusPresentation(status, { providerId, dataOrigin, collectionMode, freshness });
  return (
    <span
      role="img"
      aria-label={presentation.label}
      title={presentation.title}
      data-status={status}
      data-tone={presentation.tone}
      className="inline-block w-[9px] h-[9px] rounded-[1px] shrink-0"
      style={{ background: "var(--tone)" }}
    />
  );
}

export function CapBadge({ label, on }: { label: string; on: boolean }) {
  if (!on) return null;
  return <Tag>{label}</Tag>;
}

export function ConfidenceBadge({
  conf,
  showContext = false,
  dataOrigin,
  freshness,
}: {
  conf: VerificationConfidence;
  showContext?: boolean;
  dataOrigin?: DataOrigin;
  freshness?: FreshnessTier;
}) {
  const sourceVerified = conf === "verified" && dataOrigin === "live_collector";
  const humanVerified = conf === "verified" && dataOrigin === "production";
  const baseLabel = sourceVerified
    ? "Source verified"
    : humanVerified
      ? "Human verified"
      : (CONF_LABELS[conf] ?? conf);
  const evidenceStale = freshness != null && !["likely", "live_verified"].includes(freshness);
  const label = evidenceStale ? `${baseLabel} · ${freshness}` : baseLabel;
  const tone = evidenceStale
    ? freshness === "expired"
      ? "bad"
      : freshness === "stale"
        ? "alert"
        : "warn"
    : CONF_TONE[conf] ?? "neutral";
  const title = evidenceStale
    ? `Confidence is based on evidence that is ${freshness}; it does not establish a current claim.`
    : sourceVerified
      ? "Automated source corroboration is not a human/admin review."
      : humanVerified
        ? "A human/admin verified this route and its evidence."
        : `Confidence: ${CONF_LABELS[conf] ?? conf}`;
  return (
    <Signal tone={tone} title={title}>
      {showContext ? (
        <>
          <span className="text-[10px] font-normal uppercase tracking-[0.04em] text-[var(--fg-mute)]">Confidence:</span>
          {label}
        </>
      ) : label}
    </Signal>
  );
}

export function FreshnessBadge({ tier, showContext = false }: { tier: FreshnessTier; showContext?: boolean }) {
  return (
    <Signal tone={FRESHNESS_TONE[tier] ?? "neutral"} title={`Data freshness: ${FRESHNESS_LABELS[tier]}`}>
      {showContext ? (
        <>
          <span className="text-[10px] font-normal uppercase tracking-[0.04em] text-[var(--fg-mute)]">Freshness:</span>
          {FRESHNESS_LABELS[tier]}
        </>
      ) : FRESHNESS_LABELS[tier]}
    </Signal>
  );
}

export function CategoryBadge({ category }: { category: ProviderCategory }) {
  return <span className="eyebrow">{CATEGORY_LABELS[category]}</span>;
}

export function OpenBadge({ open }: { open: boolean }) {
  if (!open) return null;
  return (
    <Tag tone="olive" title="Open weights / open source">
      Open
    </Tag>
  );
}

/** Capability summary as a compact monospace line. */
export function Caps({
  coding,
  vision,
  reasoning,
  tools,
  json,
  className = "",
}: {
  coding?: number | null;
  vision?: boolean;
  reasoning?: boolean;
  tools?: boolean;
  json?: boolean;
  className?: string;
}) {
  const items: { k: string; title: string; strong?: boolean }[] = [];
  if (coding) items.push({ k: `Code ${coding}/5`, title: `Coding capability ${coding} of 5`, strong: coding >= 4 });
  if (reasoning) items.push({ k: "Reasoning", title: "Reasoning support" });
  if (vision) items.push({ k: "Vision", title: "Accepts images" });
  if (tools) items.push({ k: "Tools", title: "Tool / function calling" });
  if (json) items.push({ k: "JSON", title: "Structured output" });
  if (items.length === 0) return <span className={`text-[12px] text-[var(--fg-mute)] ${className}`}>—</span>;
  return (
    <span className={`inline-flex flex-wrap gap-x-3 gap-y-0.5 mono text-[11.5px] text-[var(--fg-dim)] ${className}`}>
      {items.map((i) => (
        <span key={i.k} title={i.title} className={i.strong ? "text-[var(--fg)] font-medium" : undefined}>
          {i.k}
        </span>
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Layout pieces                                                       */
/* ------------------------------------------------------------------ */

export function PageHeader({
  eyebrow,
  title,
  lede,
  actions,
  children,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  lede?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 pb-5 border-b border-[var(--ink)]">
      {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <h1 className="display text-[30px] sm:text-[38px]">{title}</h1>
        {actions ? <div className="flex flex-wrap gap-2 shrink-0">{actions}</div> : null}
      </div>
      {lede ? <div className="lede">{lede}</div> : null}
      {children}
    </header>
  );
}

export function SectionHead({
  title,
  count,
  desc,
  href,
  linkLabel = "View all",
  as: As = "h2",
}: {
  title: React.ReactNode;
  count?: number;
  desc?: React.ReactNode;
  href?: string;
  linkLabel?: string;
  as?: "h2" | "h3";
}) {
  return (
    <div className="flex flex-col gap-1 pb-2 border-b border-[var(--border-strong)]">
      <div className="flex items-baseline justify-between gap-3">
        <As className="display text-[19px] sm:text-[21px]">
          {title}
          {count != null ? <span className="num text-[13px] text-[var(--fg-mute)] font-normal ml-2 tracking-normal">{count}</span> : null}
        </As>
        {href ? (
          <Link href={href} className="text-[12.5px] text-[var(--fg-dim)] link-quiet hover:text-[var(--fg)] shrink-0">
            {linkLabel} <span aria-hidden>→</span>
          </Link>
        ) : null}
      </div>
      {desc ? <p className="text-[13px] text-[var(--fg-dim)]">{desc}</p> : null}
    </div>
  );
}

export function EmptyState({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="border border-dashed border-[var(--border-strong)] rounded-[var(--radius)] px-5 py-8 text-center text-[13.5px] text-[var(--fg-dim)] flex flex-col items-center gap-3">
      <div>{children}</div>
      {action}
    </div>
  );
}

export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="eyebrow hover:text-[var(--fg)] w-fit">
      <span aria-hidden>←</span> {children}
    </Link>
  );
}

/** A labelled figure for stat strips. */
export function Figure({
  value,
  label,
  sub,
  href,
  prefetch,
  tone,
}: {
  value: React.ReactNode;
  label: string;
  sub?: string;
  href?: string;
  prefetch?: boolean;
  tone?: Tone;
}) {
  const inner = (
    <>
      <div className="num text-[28px] sm:text-[34px] leading-none font-medium tracking-tight" data-tone={tone} style={tone ? { color: "var(--tone)" } : undefined}>
        {value}
      </div>
      <div className="text-[12.5px] text-[var(--fg-dim)] mt-2 leading-snug">{label}</div>
      {sub ? <div className="text-[11px] text-[var(--fg-mute)] mono mt-0.5">{sub}</div> : null}
    </>
  );
  const cls = "block px-4 py-4 sm:px-5";
  return href ? (
    <Link href={href} prefetch={prefetch} className={`${cls} group hover:!bg-[var(--bg-elev2)] transition-colors`}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

export function FigureStrip({ children, cols = 5 }: { children: React.ReactNode; cols?: 2 | 3 | 4 | 5 }) {
  // Hairline grid: 1px gaps over a border-coloured backdrop. Odd trailing
  // cells span the row on two-column layouts so no empty block shows.
  const map = {
    2: "grid-cols-2",
    3: "grid-cols-2 sm:grid-cols-3",
    4: "grid-cols-2 md:grid-cols-4",
    5: "grid-cols-2 lg:grid-cols-5",
  } as const;
  return (
    <div
      data-figure-cols={cols}
      className={`figure-strip grid gap-px overflow-hidden rounded-[var(--radius)] border border-[var(--border)] ${map[cols]} [&>*]:bg-[var(--bg-elev)]`}
      style={{ background: "var(--border)" }}
    >
      {children}
    </div>
  );
}

export function KV({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-[13px]">
      <span className="text-[var(--fg-dim)]">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

export function ExternalLink({ href, children, className = "" }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`link ${className}`}>
      {children}
      <span aria-hidden className="ml-0.5 text-[var(--fg-mute)]">↗</span>
    </a>
  );
}
