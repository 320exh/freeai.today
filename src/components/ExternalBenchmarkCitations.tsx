import {
  getExternalBenchmarkCitations,
  type ExternalBenchmarkScope,
} from "@/lib/external-benchmark-citations";

function scopeLabel(scope: ExternalBenchmarkScope): string {
  return scope === "model_plus_harness" ? "Model + harness" : "Model";
}

export function ExternalBenchmarkCitations({ modelId }: { modelId: string }) {
  const citations = getExternalBenchmarkCitations(modelId);
  if (citations.length === 0) return null;

  return (
    <section
      className="sheet px-4 py-4 flex flex-col gap-3"
      aria-labelledby="external-benchmark-results"
    >
      <div>
        <h2 id="external-benchmark-results" className="eyebrow">
          External benchmark citations
        </h2>
        <p className="mt-1 text-[12px] text-[var(--fg-dim)] leading-relaxed">
          Publisher-reported results. These are not FreeAI.today measurements,
          provider-route results, or coding capability scores.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {citations.map((citation) => (
          <li
            key={`${citation.benchmark}:${citation.catalogModelId}`}
            className="border-t border-dashed border-[var(--border)] pt-3"
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="font-medium">{citation.benchmark}</h3>
              <span className="num text-[18px]">{citation.score}</span>
              <span className="text-[11.5px] text-[var(--fg-mute)]">
                {scopeLabel(citation.scope)}
              </span>
            </div>
            <p className="text-[12px] text-[var(--fg-dim)]">
              {citation.evaluatedModel} · {citation.metric}
              {citation.harness ? ` · ${citation.harness}` : ""}
            </p>
            <p className="text-[11.5px] text-[var(--fg-mute)] leading-relaxed">
              {citation.provenanceNote}
            </p>
            <p className="text-[11.5px]">
              <a
                href={citation.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="link"
              >
                {citation.sourceTitle} <span aria-hidden>↗</span>
              </a>
              {" · "}
              <span className="text-[var(--fg-mute)]">
                source license:{" "}
                {citation.sourceLicenseUrl ? (
                  <a
                    href={citation.sourceLicenseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="link"
                  >
                    {citation.sourceLicense}
                  </a>
                ) : (
                  citation.sourceLicense
                )}
              </span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
