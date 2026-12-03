"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { CompareModel } from "@/lib/compare";
import { MAX_COMPARE_MODELS, parseCompareIds } from "@/lib/compare-selection";
import { PageHeader } from "./ui";

const ACCESS_LABEL: Record<string, string> = {
  completely_free: "Completely Free",
  free_tier: "Free Tier",
  free_credits: "Free Credits",
  free_with_limits: "Free w/ Limits",
  free_through_aggregator: "Via Aggregator",
  free_through_harness: "Via Harness",
  free_local: "Local",
  temporarily_free: "Temp Free",
  community_unofficial: "Community",
  direct_api: "Direct API",
};

function daysAgo(iso: string | null) {
  if (!iso) return "never";
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return iso;
  const days = Math.floor((Date.now() - d) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days}d ago`;
}

export function CompareClient({ models, totalModels }: { models: CompareModel[]; totalModels: number }) {
  const searchParams = useSearchParams();
  const selected = useMemo(
    () => parseCompareIds(searchParams.get("ids"), models),
    [models, searchParams],
  );
  const [q, setQ] = useState("");

  const updateUrl = useCallback((ids: string[]) => {
    const params = new URLSearchParams(searchParams.toString());
    if (ids.length > 0) params.set("ids", ids.join(","));
    else params.delete("ids");

    const query = params.toString();
    const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) window.history.replaceState(null, "", nextUrl);
  }, [searchParams]);

  useEffect(() => {
    updateUrl(selected);
  }, [selected, updateUrl]);

  const toggle = (id: string) => {
    if (!selected.includes(id) && selected.length >= MAX_COMPARE_MODELS) return;
    const next = selected.includes(id)
      ? selected.filter((selectedId) => selectedId !== id)
      : [...selected, id];
    updateUrl(next);
  };

  const chosen = useMemo(() => models.filter((m) => selected.includes(m.id)), [models, selected]);
  const filtered = useMemo(
    () => models.filter((m) => m.name.toLowerCase().includes(q.toLowerCase()) || m.family?.toLowerCase().includes(q.toLowerCase())),
    [models, q]
  );

  const rows: { label: string; get: (m: CompareModel) => React.ReactNode }[] = [
    { label: "Provider", get: (m) => m.providerId },
    { label: "Free access", get: (m) => (m.bestAccessType ? ACCESS_LABEL[m.bestAccessType] : "—") },
    { label: "Free routes", get: (m) => m.freeRouteCount },
    { label: "Free quota", get: (m) => m.routes.map((r) => r.dailyLimit ? `${r.dailyLimit}/day` : r.freeQuotaValue ? `${r.freeQuotaValue}${r.freeQuotaUnit ? " " + r.freeQuotaUnit : ""}${r.freeQuotaPeriod ? "/" + r.freeQuotaPeriod : ""}` : "—").join(", ") || "—" },
    { label: "Rate limit", get: (m) => m.routes.map((r) => (r.rateLimitRpm ? `${r.rateLimitRpm}/min` : "—")).join(", ") || "—" },
    { label: "Context", get: (m) => (m.contextWindow ? m.contextWindow.toLocaleString() : "—") },
    { label: "Coding", get: (m) => (m.codingCapability ? `${m.codingCapability}/5` : "—") },
    { label: "Reasoning", get: (m) => (m.reasoningSupport ? "✓" : "—") },
    { label: "Vision", get: (m) => (m.visionSupport ? "✓" : "—") },
    { label: "Tool calling", get: (m) => (m.toolCalling ? "✓" : "—") },
    { label: "Structured out", get: (m) => (m.structuredOutput ? "✓" : "—") },
    { label: "Open source", get: (m) => (m.isOpenSource ? "✓" : "—") },
    { label: "API key", get: (m) => (m.routes.some((r) => r.requiresApiKey) ? "required" : "not required") },
    { label: "Payment", get: (m) => (m.noPaymentMethod ? "not required" : "required") },
    { label: "Harnesses", get: (m) => m.harnessCount },
    { label: "Confidence", get: (m) => m.bestConfidence },
    { label: "Last verified", get: (m) => daysAgo(m.routes[0]?.lastVerifiedAt ?? null) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Side by side"
        title="Compare Models"
        lede="Select up to 6 models to compare free-access properties side by side."
      />

      <div className="grid lg:grid-cols-[290px_minmax(0,1fr)] gap-6 items-start">
        <div className="sheet flex flex-col lg:sticky lg:top-[calc(var(--header-h)+16px)]">
          <div className="p-3 flex flex-col gap-2 border-b border-[var(--border)]">
            <label htmlFor="compare-q" className="sr-only">Filter models</label>
            <input id="compare-q" type="search" className="input w-full" placeholder="Filter models…" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="flex items-center justify-between">
              <span className="eyebrow">
                <span className="num text-[var(--fg)]">{selected.length}</span>/{MAX_COMPARE_MODELS} selected
              </span>
              {selected.length > 0 && (
                <button type="button" onClick={() => updateUrl([])} className="text-[12px] text-[var(--fg-dim)] hover:text-[var(--fg)] underline underline-offset-2">
                  Clear
                </button>
              )}
            </div>
            <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {selected.length} of {MAX_COMPARE_MODELS} selected
            </p>
            <p className="text-[11px] text-[var(--fg-dim)]">
              {models.length} of {totalModels} free models loaded
            </p>
          </div>
          <div className="flex flex-col p-1.5 max-h-[40vh] lg:max-h-[60vh] overflow-y-auto scrollbar-thin" role="group" aria-label="Models to compare">
            {filtered.length === 0 ? (
              <div className="text-[var(--fg-dim)] text-[13px] p-2">No models match “{q}”.</div>
            ) : (
              filtered.map((m) => {
                const on = selected.includes(m.id);
                const full = !on && selected.length >= MAX_COMPARE_MODELS;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggle(m.id)}
                    aria-pressed={on}
                    className={`toggle !m-0 !w-full !px-2 ${full ? "opacity-50" : ""}`}
                    title={full ? "Maximum of 6 models selected" : undefined}
                  >
                    <span className="box" aria-hidden />
                    <span className="truncate">{m.name}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="min-w-0">
          {chosen.length === 0 ? (
            <div className="border border-dashed border-[var(--border-strong)] rounded-[var(--radius)] px-5 py-12 text-center text-[13.5px] text-[var(--fg-dim)]">
              Select models from the list to compare.
            </div>
          ) : (
            <div className="sheet table-wrap scrollbar-thin">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 min-w-[120px]">Property</th>
                    {chosen.map((m) => (
                      <th key={m.id} className="min-w-[160px] border-l border-[var(--border)] !normal-case !tracking-normal !text-[13px] !font-sans">
                        <Link href={`/models/${m.id}`} className="link font-semibold !text-[var(--fg)]">{m.name}</Link>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.label}>
                      <td className="sticky left-0 z-10 bg-[var(--bg-elev)] eyebrow !text-[10.5px] whitespace-nowrap">{row.label}</td>
                      {chosen.map((m) => (
                        <td key={m.id} className="border-l border-[var(--border)] text-[13px]">{row.get(m)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
