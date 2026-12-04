import Link from "next/link";
import { getChangePage, getModel, getProvider } from "@/lib/queries";
import { getCategorizedChanges, CHANGE_CATEGORY_META } from "@/lib/intelligence";
import { daysAgo } from "@/lib/format";
import { EmptyState, PageHeader, Signal, type Tone } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free Model Change History",
  description: "A timeline of free AI model availability changes: newly free, removed, quota changes, and pricing shifts.",
  alternates: { canonical: "/changes" },
};

const FIELD_LABEL: Record<string, string> = {
  added: "Added",
  removed: "Removed",
  status_change: "Status change",
  quota_change: "Quota change",
  rate_limit_change: "Rate limit change",
  pricing_change: "Pricing change",
  provider_change: "Provider change",
  harness_compatibility_change: "Harness compat",
};

// Semantic tone per change category (replaces the raw hex colours in CHANGE_CATEGORY_META for display).
const CATEGORY_TONE: Record<string, Tone> = {
  became_free: "ok",
  became_paid: "warn",
  limit_decreased: "alert",
  limit_increased: "ok",
  limit_changed: "info",
  removed: "bad",
  restored: "ok",
  provider_changed: "info",
};

const CATEGORY_SIGN: Record<string, string> = {
  became_free: "+",
  became_paid: "$",
  limit_decreased: "↓",
  limit_increased: "↑",
  limit_changed: "↕",
  removed: "−",
  restored: "↺",
  provider_changed: "⇄",
};

const PAGE_SIZE = 50;

function firstParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() || null;
}

function positivePage(value: string | null): number {
  if (!value || !/^\d+$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

function changesHref(
  category: string | null,
  provider: string | null,
  model: string | null,
  page = 1,
): string {
  const params = new URLSearchParams();
  if (category) params.set("cat", category);
  if (provider) params.set("prov", provider);
  if (model) params.set("model", model);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/changes?${query}` : "/changes";
}

function entityName(entityId: string): string {
  const model = getModel(entityId);
  if (model) return model.name;
  const lastSeparator = entityId.lastIndexOf("__");
  if (lastSeparator > 0) {
    const routeModel = getModel(entityId.slice(0, lastSeparator));
    if (routeModel) return routeModel.name;
  }
  return entityId;
}

export default async function ChangesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const catFilter = firstParam(sp.cat);
  const providerFilter = firstParam(sp.prov);
  const modelFilter = firstParam(sp.model);
  const requestedPage = positivePage(firstParam(sp.page));
  const filters = {
    category: catFilter,
    provider: providerFilter,
    model: modelFilter,
  };
  let pageData = getChangePage(filters, {
    limit: PAGE_SIZE,
    offset: (requestedPage - 1) * PAGE_SIZE,
  });
  const pageCount = Math.max(1, Math.ceil(pageData.total / PAGE_SIZE));
  const pageNumber = Math.min(requestedPage, pageCount);
  if (pageNumber !== requestedPage) {
    pageData = getChangePage(filters, {
      limit: PAGE_SIZE,
      offset: (pageNumber - 1) * PAGE_SIZE,
    });
  }
  const changes = pageData.changes;
  const categorized = getCategorizedChanges(changes);
  const allCategoryCount = Object.values(pageData.categoryCounts).reduce((sum, count) => sum + count, 0);

  const categories = Object.keys(CHANGE_CATEGORY_META) as Array<keyof typeof CHANGE_CATEGORY_META>;
  const firstResult = pageData.total === 0 ? 0 : pageData.offset + 1;
  const lastResult = Math.min(pageData.offset + changes.length, pageData.total);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Timeline"
        title="Change History"
        lede="A timeline of free-access changes across tracked models and providers, grouped by category."
      />

      <form action="/changes" method="get" className="sheet grid sm:grid-cols-[1fr_1fr_auto_auto] items-end gap-3 p-3">
        {catFilter && <input type="hidden" name="cat" value={catFilter} />}
        <label className="field-label">
          Provider ID
          <input className="input w-full" type="search" name="prov" defaultValue={providerFilter ?? ""} maxLength={120} />
        </label>
        <label className="field-label">
          Model ID
          <input className="input w-full" type="search" name="model" defaultValue={modelFilter ?? ""} maxLength={160} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm">Apply filters</button>
        {(catFilter || providerFilter || modelFilter) && (
          <Link href={changesHref(null, null, null)} className="btn btn-sm">Clear filters</Link>
        )}
      </form>

      <nav aria-label="Change categories" className="tabs -mt-2">
        <Link
          href={changesHref(null, providerFilter, modelFilter)}
          className="tab"
          aria-current={!catFilter ? "page" : undefined}
        >
          All <span className="count">{allCategoryCount}</span>
        </Link>
        {categories.map((key) => {
          const meta = CHANGE_CATEGORY_META[key];
          const n = pageData.categoryCounts[key] ?? 0;
          const active = catFilter === key;
          return (
            <Link
              key={key}
              href={changesHref(key, providerFilter, modelFilter)}
              className="tab"
              aria-current={active ? "page" : undefined}
            >
              <span className="signal" data-tone={CATEGORY_TONE[key] ?? "neutral"} aria-hidden />
              {meta.label} <span className="count">{n}</span>
            </Link>
          );
        })}
      </nav>

      {categorized.length === 0 ? (
        <EmptyState>
          {pageData.total === 0
            ? "No changes recorded yet."
            : "No categorized changes on this page. Raw field-level entries are available below."}
        </EmptyState>
      ) : (
        <ol className="sheet ruled overflow-hidden">
          {categorized.map((c) => {
            const meta = CHANGE_CATEGORY_META[c.category];
            const tone = CATEGORY_TONE[c.category] ?? "neutral";
            return (
              <li key={c.id} className="px-4 py-3.5 grid grid-cols-[28px_minmax(0,1fr)] sm:grid-cols-[84px_28px_minmax(0,1fr)] gap-x-3 gap-y-1">
                <span className="hidden sm:block num text-[11.5px] text-[var(--fg-mute)] pt-0.5">{daysAgo(c.detectedAt)}</span>
                <span
                  data-tone={tone}
                  aria-hidden
                  className="w-7 h-7 rounded-[3px] flex items-center justify-center num text-[13px] font-semibold"
                  style={{ background: "var(--tone-bg)", color: "var(--tone)", border: "1px solid var(--tone-bd)" }}
                >
                  {CATEGORY_SIGN[c.category] ?? "•"}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap">
                    <span className="font-semibold text-[14px]">{c.entityName}</span>
                    <span className="mono text-[11px] uppercase tracking-[0.05em] tone-text" data-tone={tone}>{meta?.label ?? c.category}</span>
                    {c.scope !== "global" && c.providerId && (
                      <Link href={`/providers/${c.providerId}`} className="text-[12.5px] text-[var(--fg-dim)] link-quiet hover:text-[var(--fg)]">
                        {getProvider(c.providerId)?.name ?? c.providerId}
                      </Link>
                    )}
                    {c.verifiedAt ? <Signal tone="ok">Verified</Signal> : <Signal tone="warn">Unverified</Signal>}
                    <span className="sm:hidden num text-[11px] text-[var(--fg-mute)] ml-auto">{daysAgo(c.detectedAt)}</span>
                  </div>
                  {(c.oldValue || c.newValue) && (
                    <div className="mono text-[12.5px] text-[var(--fg-dim)] mt-1 break-words">
                      {c.oldValue && <del>{c.oldValue}</del>}
                      {c.oldValue && c.newValue && <span aria-hidden> → </span>}
                      {c.newValue && <ins className="no-underline text-[var(--fg)]">{c.newValue}</ins>}
                    </div>
                  )}
                  {c.notes && <div className="text-[13px] text-[var(--fg-dim)] mt-0.5">{c.notes}</div>}
                  {c.sourceUrl && (
                    <a href={c.sourceUrl} target="_blank" rel="noreferrer" className="link text-[12px] mt-0.5 inline-block">
                      Source <span aria-hidden>↗</span>
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <nav aria-label="Change history pages" className="flex items-center justify-between gap-3">
        {pageNumber > 1 ? (
          <Link
            href={changesHref(catFilter, providerFilter, modelFilter, pageNumber - 1)}
            className="btn btn-sm"
          >
            ← Newer changes
          </Link>
        ) : <span />}
        <span className="num text-[12px] text-[var(--fg-mute)] text-center">
          Showing {firstResult}–{lastResult} of {pageData.total} change records · Page {pageNumber} of {pageCount}
        </span>
        {pageNumber < pageCount ? (
          <Link
            href={changesHref(catFilter, providerFilter, modelFilter, pageNumber + 1)}
            className="btn btn-sm"
          >
            Older changes →
          </Link>
        ) : <span />}
      </nav>

      <details className="disclosure sheet px-4 py-3 text-[12.5px] text-[var(--fg-dim)]">
        <summary className="cursor-pointer text-[var(--fg)] font-medium w-fit">
          Raw field-level changes on this page <span className="num text-[var(--fg-mute)] font-normal">{changes.length}</span>
        </summary>
        <div className="mt-3 ruled">
          {changes.map((c) => (
            <div key={c.id} className="py-2 flex gap-3">
              <span className="w-40 shrink-0 mono text-[11.5px]">{FIELD_LABEL[c.fieldChanged ?? ""] ?? c.fieldChanged ?? ""}</span>
              <span className="flex-1 min-w-0 break-words">{entityName(c.entityId)}</span>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
