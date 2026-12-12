import { getCodingUseEvidence } from "@/lib/coding-use-evidence";

export function CodingUseDocumentation({ availabilityId }: { availabilityId: string }) {
  const evidence = getCodingUseEvidence(availabilityId);

  return (
    <div
      className="text-[12px] text-[var(--fg-dim)] leading-relaxed"
      aria-label="Coding use documentation"
    >
      {evidence ? (
        <>
          <span className="font-medium text-[var(--fg)]">Coding use documented</span>
          {" · "}
          <span>{evidence.statement}</span>
          {" "}
          <span className="text-[var(--fg-mute)]">
            Applicable variant: {evidence.modelVariant} (
            <code className="mono">{evidence.providerModelId}</code>)
            {" · "}checked {evidence.checkedAt}
          </span>
          {" · "}
          <a
            href={evidence.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="link"
          >
            {evidence.sourceTitle} <span aria-hidden>↗</span>
          </a>
        </>
      ) : (
        <>
          <span className="font-medium text-[var(--fg)]">Coding use documentation</span>
          {" · "}
          <span>Unknown — no exact-model source is recorded for this route.</span>
        </>
      )}
    </div>
  );
}
