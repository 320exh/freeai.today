import { Suspense } from "react";
import Link from "next/link";
import { getAllProviders, getAllHarnesses, queryModels } from "@/lib/queries";
import { ModelList } from "@/components/ModelCard";
import { EmptyState, PageHeader } from "@/components/ui";
import { FilterBar } from "@/components/FilterBar";
import type { ModelFilters } from "@/lib/queries";
import type { AccessType, VerificationConfidence, DataOrigin, CollectionMode } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free AI Models",
  description: "Browse free AI models with current access routes, provider details, capability filters, and verification context.",
  alternates: { canonical: "/models" },
};

function csv(v: string | string[] | undefined): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v[0] : v).split(",").filter(Boolean);
}
function bool(v: string | string[] | undefined): boolean {
  return v === "1" || v === "true";
}

export default async function ModelsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const providers = getAllProviders();
  const harnesses = getAllHarnesses();

  const filters: ModelFilters = {
    q: typeof sp.q === "string" ? sp.q : undefined,
    access: csv(sp.access) as AccessType[],
    verified: csv(sp.verified) as VerificationConfidence[],
    origin: csv(sp.origin) as DataOrigin[],
    collection_mode: csv(sp.collection_mode) as CollectionMode[],
    coding: bool(sp.coding),
    reasoning: bool(sp.reasoning),
    vision: bool(sp.vision),
    toolCalling: bool(sp.toolCalling),
    structuredOutput: bool(sp.structuredOutput),
    longContext: bool(sp.longContext),
    openSource: bool(sp.openSource),
    provider: csv(sp.provider),
    harness: typeof sp.harness === "string" ? sp.harness : undefined,
    noPayment: bool(sp.nopay) || bool(sp.noCard),
    noSignup: bool(sp.nosignup),
    apiKeyRequired: sp.apikey === "1" ? true : sp.apikey === "0" ? false : null,
    minContext: sp.minctx ? Number(sp.minctx) : undefined,
    sort: (typeof sp.sort === "string" ? (sp.sort as ModelFilters["sort"]) : "live-first"),
  };

  const results = queryModels(filters);
  const seedInResults = results.filter((m) => m.dataQuality === "seed" || m.dataQuality === "mixed").length;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Catalogue"
        title="Models"
        actions={
          <Link href="/best" className="btn">
            Best free rankings <span aria-hidden>→</span>
          </Link>
        }
        lede={
          <>
            <span className="num text-[var(--fg)]">{results.length}</span> model{results.length === 1 ? "" : "s"} matching current filters
            {filters.q ? ` for “${filters.q}”` : ""}.
            {seedInResults > 0 && (
              <span className="block text-[13px] mt-1 tone-text" data-tone="seed">
                {seedInResults} of these rely on demo/seed data — confirm against the linked source before relying.
              </span>
            )}
          </>
        }
      />

      <div className="grid lg:grid-cols-[290px_minmax(0,1fr)] gap-6 items-start">
        <Suspense fallback={<div className="sheet p-4 text-[var(--fg-dim)] text-[13px]">Loading filters…</div>}>
          <FilterBar
            providers={providers}
            harnesses={harnesses}
            resultCount={results.length}
            resultNoun={{ singular: "model", plural: "models" }}
          />
        </Suspense>

        <div className="min-w-0">
          {results.length === 0 ? (
            <EmptyState
              action={
                <Link href="/models" className="btn btn-sm">
                  Reset filters
                </Link>
              }
            >
              No models match these filters.
            </EmptyState>
          ) : (
            <ModelList models={results} />
          )}
        </div>
      </div>
    </div>
  );
}
