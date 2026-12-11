"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import type { AccessType, Provider, Harness, DataOrigin, CollectionMode } from "@/lib/types";
import { ACCESS_LABELS } from "@/lib/format";
import { DEFAULT_EXPIRING_DAYS, parseExpiringDays } from "@/lib/expiring";

const ACCESS_TYPES: AccessType[] = [
  "completely_free",
  "free_tier",
  "free_credits",
  "free_with_limits",
  "free_through_aggregator",
  "free_local",
  "temporarily_free",
  "community_unofficial",
  "direct_api",
];

const CAPS = [
  { key: "coding", label: "Coding" },
  { key: "vision", label: "Vision" },
  { key: "reasoning", label: "Reasoning" },
  { key: "toolCalling", label: "Tools" },
  { key: "structuredOutput", label: "JSON" },
  { key: "longContext", label: "100K+ ctx" },
  { key: "openSource", label: "Open" },
];

const REQS = [
  {
    key: "nopay",
    label: "No payment method required",
    helpText: "Routes with unknown payment requirements are excluded. Signup or an API key may still be required.",
  },
  { key: "nosignup", label: "No signup" },
];

const VERIFIED = [
  { key: "verified", label: "Verified" },
  { key: "likely", label: "Likely" },
  { key: "unverified", label: "Unverified" },
];

const ORIGINS: { key: DataOrigin; label: string }[] = [
  { key: "live_collector", label: "Live collector" },
  { key: "production", label: "Verified production" },
  { key: "seed", label: "Demo / Seed" },
  { key: "user_report", label: "User report" },
];

const COLLECTION_MODES: { key: CollectionMode; label: string; tooltip?: string }[] = [
  { key: "live", label: "Live" },
  { key: "frozen", label: "Frozen fallback", tooltip: "Collector fallback data (frozen snapshot used when live collection fails or no API key is available). Not live-verified." },
  { key: "seed", label: "Demo / Seed" },
];

const SORTS = [
  { key: "live-first", label: "Live First" },
  { key: "relevance", label: "Relevance" },
  { key: "context", label: "Context" },
  { key: "coding", label: "Coding" },
  { key: "recent", label: "Newest" },
  { key: "freshness", label: "Freshness" },
  { key: "reliability", label: "Reliability" },
];

export function FilterBar({
  providers,
  harnesses,
  resultCount,
  resultNoun,
  showExpiring = false,
}: {
  providers: Provider[];
  harnesses: Harness[];
  resultCount: number;
  resultNoun: { singular: string; plural: string };
  showExpiring?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");

  // Re-sync the query input whenever the URL search params object changes
  // (filter toggles, back/forward navigation). Adjusting state during render
  // is React's documented replacement for calling setState inside an effect.
  const [prevSp, setPrevSp] = useState(sp);
  if (prevSp !== sp) {
    setPrevSp(sp);
    setQ(sp.get("q") ?? "");
  }

  function current(): URLSearchParams {
    return new URLSearchParams(Array.from(sp.entries()));
  }
  function toggleCSV(key: string, value: string) {
    const p = current();
    const set = new Set((p.get(key) ?? "").split(",").filter(Boolean));
    if (set.has(value)) set.delete(value);
    else set.add(value);
    if (set.size) p.set(key, Array.from(set).join(","));
    else p.delete(key);
    router.push(`${pathname}?${p.toString()}`);
  }
  function setBool(key: string, on: boolean) {
    const p = current();
    if (on) p.set(key, "1");
    else p.delete(key);
    router.push(`${pathname}?${p.toString()}`);
  }
  function setVal(key: string, value: string) {
    const p = current();
    if (value) p.set(key, value);
    else p.delete(key);
    router.push(`${pathname}?${p.toString()}`);
  }
  function hasCSV(key: string, value: string) {
    return (sp.get(key) ?? "").split(",").includes(value);
  }
  function hasBool(key: string) {
    return sp.get(key) === "1";
  }
  const expiringDays = showExpiring ? parseExpiringDays(sp.get("expiring")) : undefined;
  function reset() {
    router.push(pathname);
  }

  const activeCount =
    (sp.get("q") ? 1 : 0) +
    ACCESS_TYPES.filter((a) => hasCSV("access", a)).length +
    CAPS.filter((c) => hasBool(c.key)).length +
    REQS.filter((r) => hasBool(r.key)).length +
    VERIFIED.filter((v) => hasCSV("verified", v.key)).length +
    ORIGINS.filter((o) => hasCSV("origin", o.key)).length +
    COLLECTION_MODES.filter((c) => hasCSV("collection_mode", c.key)).length +
    (sp.get("provider") ? 1 : 0) +
    (sp.get("harness") ? 1 : 0) +
    (sp.get("minctx") ? 1 : 0) +
    (expiringDays !== undefined ? 1 : 0);

  const [open, setOpen] = useState(false);

  return (
    <aside
      aria-label="Filters"
      className="sheet flex flex-col lg:sticky lg:top-[calc(var(--header-h)+16px)] lg:max-h-[calc(100vh-var(--header-h)-32px)] lg:overflow-y-auto scrollbar-thin"
    >
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {resultCount} {resultCount === 1 ? resultNoun.singular : resultNoun.plural}{" "}
        {resultCount === 1 ? "matches" : "match"}
      </p>
      <div className="p-3 flex flex-col gap-2 border-b border-[var(--border)]">
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setVal("q", q.trim());
          }}
        >
          <label htmlFor="filter-q" className="sr-only">Search models, providers, families</label>
          <input
            id="filter-q"
            type="search"
            className="input flex-1 min-w-0"
            placeholder="Search models, providers, families…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            Search
          </button>
        </form>
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            className="lg:hidden btn btn-sm"
            aria-expanded={open}
            aria-controls="filter-groups"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Hide filters" : "Show filters"}
            {activeCount > 0 && <span className="num text-[11px]">({activeCount})</span>}
          </button>
          <span className="hidden lg:inline eyebrow">Filters</span>
          {activeCount > 0 && (
            <button type="button" className="text-[12px] text-[var(--fg-dim)] hover:text-[var(--fg)] underline underline-offset-2" onClick={reset} title="Clear filters">
              Clear all ({activeCount})
            </button>
          )}
        </div>
      </div>

      <div id="filter-groups" className={`${open ? "flex" : "hidden"} lg:flex flex-col`}>
        <FilterRow label="Sort">
          <select aria-label="Sort" className="input w-full" value={sp.get("sort") ?? "relevance"} onChange={(e) => setVal("sort", e.target.value)}>
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </FilterRow>

        <FilterRow label="Access" grid>
          {ACCESS_TYPES.map((a) => (
            <Toggle key={a} active={hasCSV("access", a)} onClick={() => toggleCSV("access", a)}>
              {ACCESS_LABELS[a]}
            </Toggle>
          ))}
        </FilterRow>

        {showExpiring && (
          <FilterRow label="Offer expiry">
            <Toggle
              active={expiringDays !== undefined}
              onClick={() =>
                setVal("expiring", expiringDays === undefined ? String(DEFAULT_EXPIRING_DAYS) : "")
              }
            >
              {expiringDays === undefined
                ? `Ending within ${DEFAULT_EXPIRING_DAYS} days`
                : `Ending within ${expiringDays} days`}
            </Toggle>
          </FilterRow>
        )}

        <FilterRow label="Capability" grid>
          {CAPS.map((c) => (
            <Toggle key={c.key} active={hasBool(c.key)} onClick={() => setBool(c.key, !hasBool(c.key))}>
              {c.label}
            </Toggle>
          ))}
        </FilterRow>

        <FilterRow label="Requirements">
          <div className="flex flex-col">
            {REQS.map((r) => {
              const helpId = r.helpText ? `filter-${r.key}-help` : undefined;
              return (
                <div key={r.key}>
                  <Toggle
                    active={hasBool(r.key)}
                    onClick={() => setBool(r.key, !hasBool(r.key))}
                    ariaDescribedBy={helpId}
                  >
                    {r.label}
                  </Toggle>
                  {r.helpText && (
                    <p id={helpId} className="ml-7 pb-1 text-[11px] leading-snug text-[var(--fg-mute)]">
                      {r.helpText}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 mt-1">
            <label className="field-label">
              API key
              <select className="input" value={sp.get("apikey") ?? ""} onChange={(e) => setVal("apikey", e.target.value)}>
                <option value="">any</option>
                <option value="1">required</option>
                <option value="0">not required</option>
              </select>
            </label>
            <label className="field-label">
              Min context
              <select className="input" value={sp.get("minctx") ?? ""} onChange={(e) => setVal("minctx", e.target.value)}>
                <option value="">any</option>
                <option value="32000">32K</option>
                <option value="100000">100K</option>
                <option value="128000">128K</option>
                <option value="1000000">1M</option>
              </select>
            </label>
          </div>
        </FilterRow>

        <FilterRow label="Provider & harness">
          <label className="field-label">
            <span>Provider <span className="text-[var(--fg-mute)]">(single select)</span></span>
            <select className="input w-full" value={sp.get("provider") ?? ""} onChange={(e) => setVal("provider", e.target.value)}>
              <option value="">Any provider</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label mt-1">
            Harness
            <select className="input w-full" value={sp.get("harness") ?? ""} onChange={(e) => setVal("harness", e.target.value)}>
              <option value="">Any harness</option>
              {harnesses.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
        </FilterRow>

        <FilterRow label="Verification" grid>
          {VERIFIED.map((v) => (
            <Toggle key={v.key} active={hasCSV("verified", v.key)} onClick={() => toggleCSV("verified", v.key)}>
              {v.label}
            </Toggle>
          ))}
        </FilterRow>

        <FilterRow label="Data source" grid>
          {ORIGINS.map((o) => (
            <Toggle key={o.key} active={hasCSV("origin", o.key)} onClick={() => toggleCSV("origin", o.key)}>
              {o.label}
            </Toggle>
          ))}
        </FilterRow>

        <FilterRow label="Collection mode" grid>
          {COLLECTION_MODES.map((c) => (
            <Toggle key={c.key} active={hasCSV("collection_mode", c.key)} onClick={() => toggleCSV("collection_mode", c.key)} title={c.tooltip}>
              {c.label}
            </Toggle>
          ))}
        </FilterRow>
      </div>
    </aside>
  );
}

function FilterRow({ label, children, grid = false }: { label: string; children: React.ReactNode; grid?: boolean }) {
  return (
    <fieldset className="px-3 py-3 border-b border-[var(--border)] last:border-b-0 min-w-0">
      <legend className="eyebrow float-left w-full mb-1.5">{label}</legend>
      <div className={`clear-both ${grid ? "grid grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-x-3" : "flex flex-col"}`}>{children}</div>
    </fieldset>
  );
}

function Toggle({
  active,
  onClick,
  children,
  title,
  ariaDescribedBy,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
  ariaDescribedBy?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="toggle"
      aria-pressed={active}
      aria-describedby={ariaDescribedBy}
      title={title}
    >
      <span className="box" aria-hidden />
      <span className="min-w-0 leading-tight">{children}</span>
    </button>
  );
}
