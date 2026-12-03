import Link from "next/link";
import { getModelViews, rankModels, getHarnessCompat, getAllHarnesses, type ScoredModel } from "@/lib/queries";
import { recommendFreeAccess, type RecommendRequirements } from "@/lib/intelligence";
import { AccessBadge, Caps, ConfidenceBadge, EmptyState, OpenBadge, PageHeader, SectionHead } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Best Free AI Models — Rankings",
  description: "Automatically ranked free AI models for coding, reasoning, vision, long context, and coding harnesses like OpenCode and Claude Code.",
  alternates: { canonical: "/best" },
};

function harnessModelIds(harnessId: string): Set<string> {
  return new Set(getHarnessCompat({ harnessId }).filter((h) => h.freeStatus === "free").map((h) => h.modelId));
}

const PRIORITIES = [
  { v: "coding", label: "Coding" },
  { v: "reasoning", label: "Reasoning" },
  { v: "vision", label: "Vision" },
  { v: "longContext", label: "Long context" },
  { v: "general", label: "General" },
];

export default async function BestPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const priority = (one("priority") as RecommendRequirements["priority"]) || "coding";
  const prioritizeNoCard = one("noCard") === "1" || one("noCard") === "true";
  const prioritizeNoSignup = one("noSignup") === "1" || one("noSignup") === "true";
  const prioritizeNoApiKey = one("noApiKey") === "1" || one("noApiKey") === "true";
  const openSourceOnly = one("openSource") === "1" || one("openSource") === "true";
  const contextMin = one("contextMin") ? Number(one("contextMin")) : undefined;
  const harness = one("harness") || undefined;

  const reqs: RecommendRequirements = {
    priority,
    prioritizeNoCard,
    prioritizeNoSignup,
    prioritizeNoApiKey,
    openSourceOnly,
    contextMin: contextMin && Number.isFinite(contextMin) ? contextMin : undefined,
    harness,
    limit: 10,
  };
  const recommendations = recommendFreeAccess(reqs);

  const views = getModelViews().filter((m) => m.freeRouteCount > 0);
  const opencodeIds = harnessModelIds("opencode");
  const claudeCodeIds = harnessModelIds("claude-code");
  const harnesses = getAllHarnesses();
  const hasFilters = !!one("priority") || prioritizeNoCard || prioritizeNoSignup || prioritizeNoApiKey || openSourceOnly || !!contextMin || !!harness;

  const sections: {
    title: string;
    desc: string;
    scored: ScoredModel[];
  }[] = [
    { title: "Best Free Coding Models", desc: "Highest coding capability among free routes.", scored: rankModels(views, (m) => (m.codingCapability ?? 0) >= 4) },
    { title: "Best Free Reasoning Models", desc: "Models with explicit reasoning support.", scored: rankModels(views, (m) => m.reasoningSupport) },
    { title: "Best Free Vision Models", desc: "Multimodal models that accept images.", scored: rankModels(views, (m) => m.visionSupport) },
    { title: "Best Free Long-Context Models", desc: "Free models with 100K+ token context.", scored: rankModels(views, (m) => (m.contextWindow ?? 0) >= 100000) },
    { title: "Best Free Models for OpenCode", desc: "Free models confirmed compatible with OpenCode.", scored: rankModels(views, (m) => opencodeIds.has(m.id)) },
    { title: "Best Free Models for Claude Code", desc: "Free models usable via Claude Code (incl. shims).", scored: rankModels(views, (m) => claudeCodeIds.has(m.id)) },
    { title: "Best Free APIs (no card)", desc: "Free routes that do not require a payment method.", scored: rankModels(views, (m) => m.noPaymentMethod) },
    { title: "Best Free Through Aggregators", desc: "Free via aggregators like OpenRouter.", scored: rankModels(views, (m) => m.routes.some((r) => r.availability.accessType === "free_through_aggregator")) },
  ];

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow="Rankings"
        title="Best Free AI Models"
        lede={
          <>
            Rankings are <strong className="text-[var(--fg)] font-semibold">calculated</strong>, not authoritative — a weighted score over capability, free
            quota, setup friction, verification confidence, context, and current status. Always check the linked source
            before relying on an entry.
          </>
        }
      />

      {/* Recommendation engine (req 4) */}
      <section aria-labelledby="rec-h" className="sheet overflow-hidden">
        <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-[var(--border)]">
          <h2 id="rec-h" className="display text-[21px]">Find the right free model for your task</h2>
          <p className="text-[13px] text-[var(--fg-dim)] mt-1 max-w-3xl">
            Transparent ranking: each result explains <span className="text-[var(--fg)]">why it matched</span> your needs and{" "}
            <span className="text-[var(--fg)]">why it ranks above the next option</span>. No black-box scores.
          </p>
        </div>
        <form method="get" className="px-4 sm:px-5 py-4 grid gap-4 sm:grid-cols-3 lg:grid-cols-[repeat(3,minmax(0,200px))_1fr] items-end bg-[var(--bg-inset)]">
          <label className="field-label">
            I mostly need
            <select name="priority" className="input" defaultValue={priority}>
              {PRIORITIES.map((p) => (
                <option key={p.v} value={p.v}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            Min context (tokens)
            <input name="contextMin" className="input" inputMode="numeric" placeholder="100000" defaultValue={contextMin ?? ""} />
          </label>
          <label className="field-label">
            Works in harness
            <select name="harness" className="input" defaultValue={harness ?? ""}>
              <option value="">Any</option>
              {harnesses.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-3 lg:col-span-1">
            <legend className="sr-only">Requirements</legend>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="noCard" value="1" defaultChecked={prioritizeNoCard} /> No card</label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="noSignup" value="1" defaultChecked={prioritizeNoSignup} /> No signup</label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="noApiKey" value="1" defaultChecked={prioritizeNoApiKey} /> No API key</label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="openSource" value="1" defaultChecked={openSourceOnly} /> Open source</label>
          </fieldset>
          <div className="flex gap-2 sm:col-span-3 lg:col-span-4">
            <button className="btn btn-primary" type="submit">Recommend</button>
            {hasFilters && <Link href="/best" className="btn">Clear</Link>}
          </div>
        </form>

        {hasFilters && (
          <div className="border-t border-[var(--border)]">
            {recommendations.length === 0 ? (
              <div className="px-5 py-6 text-[13.5px] text-[var(--fg-dim)]">No free route satisfies these requirements.</div>
            ) : (
              <ol className="ruled">
                {recommendations.map((rec, i) => (
                  <li key={rec.routeId} className="px-4 sm:px-5 py-3.5 flex gap-4">
                    <span className="num text-[20px] leading-none w-7 shrink-0 text-[var(--fg-mute)] pt-0.5">{String(i + 1).padStart(2, "0")}</span>
                    <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                      <div className="flex items-baseline gap-x-2.5 gap-y-1 flex-wrap">
                        <Link href={`/models/${rec.modelId}`} className="font-semibold text-[14.5px] link-quiet">{rec.modelName}</Link>
                        <span className="text-[12.5px] text-[var(--fg-dim)]">via {rec.providerName}</span>
                        <AccessBadge type={rec.accessType} short />
                      </div>
                      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-[12px]">
                        {rec.matchReasons.map((r, j) => (
                          <li key={j} className="tone-text" data-tone="ok">
                            <span aria-hidden>✓ </span>
                            <span className="text-[var(--fg-dim)]">{r}</span>
                          </li>
                        ))}
                      </ul>
                      {rec.rankReasons.length > 0 && (
                        <div className="text-[12px] text-[var(--fg-mute)]">Why above the rest: {rec.rankReasons.join(" · ")}</div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="num text-[20px] leading-none font-medium">{rec.matchScore}</div>
                      <div className="eyebrow !text-[10px] mt-1">Score</div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </section>

      <nav aria-label="Ranking categories" className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px] -mt-4">
        <span className="eyebrow self-center">Jump to</span>
        {sections.map((s) => (
          <a key={s.title} href={`#${slug(s.title)}`} className="text-[var(--fg-dim)] hover:text-[var(--fg)] link-quiet">
            {s.title.replace(/^Best Free /, "")}
          </a>
        ))}
      </nav>

      <div className="grid lg:grid-cols-2 gap-x-8 gap-y-10">
        {sections.map((s) => (
          <section key={s.title} id={slug(s.title)} className="flex flex-col gap-3 min-w-0">
            <SectionHead title={s.title} desc={s.desc} count={s.scored.length} />
            {s.scored.length === 0 ? (
              <EmptyState>No models match this category.</EmptyState>
            ) : (
              <ol className="ruled">
                {s.scored.slice(0, 8).map(({ view, score }, i) => (
                  <li key={view.id}>
                    <Link href={`/models/${view.id}`} className="row-link flex items-start gap-3 py-3 px-1">
                      <span className="num text-[13px] w-6 shrink-0 text-[var(--fg-mute)] pt-0.5">{String(i + 1).padStart(2, "0")}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-[14px] truncate">{view.name}</span>
                          <OpenBadge open={view.isOpenSource} />
                        </div>
                        <div className="text-[12px] text-[var(--fg-dim)] mt-0.5 truncate">
                          {view.routes[0]?.provider.name} · {view.routes.length} free route(s) · ctx{" "}
                          <span className="num">{view.contextWindow?.toLocaleString()}</span>
                        </div>
                        <Caps className="mt-1" coding={view.codingCapability} vision={view.visionSupport} reasoning={view.reasoningSupport} />
                        <div className="flex gap-x-3 gap-y-0.5 mt-1 flex-wrap num text-[10.5px] text-[var(--fg-mute)]">
                          <ScoreChip label="cap" v={score.capability} title="Capability" />
                          <ScoreChip label="free" v={score.freeAccess} title="Free-access quality" />
                          <ScoreChip label="rel" v={score.reliability} title="Verification reliability" />
                          <ScoreChip label="fresh" v={score.freshness} title="Data freshness" />
                          <ScoreChip label="avail" v={score.availability} title="Availability status" />
                        </div>
                        {view.dataQuality !== "live" && (
                          <div className="text-[11px] mt-1 tone-text" data-tone="seed">
                            {view.dataQuality === "seed" ? "Ranked on demo/seed data." : view.dataQuality === "stale" ? "Ranked on stale/expired data." : "Ranked on mixed data quality."}
                          </div>
                        )}
                      </div>
                      <div className="text-right shrink-0 flex flex-col items-end gap-1">
                        <div className="num text-[22px] leading-none font-medium" title="Total score">{score.total}</div>
                        <ConfidenceBadge conf={view.bestConfidence} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function ScoreChip({ label, v, title }: { label: string; v: number; title?: string }) {
  return (
    <span title={title ? `${title}: ${v}` : undefined}>
      {label} <span className="text-[var(--fg-dim)]">{v}</span>
    </span>
  );
}
