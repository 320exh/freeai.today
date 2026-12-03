import Link from "next/link";
import { getAllHarnesses, getHarnessCompat } from "@/lib/queries";
import { EmptyState, PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Free Models for AI Coding Harnesses",
  description: "Which free AI models work with Claude Code, OpenCode, Cline, Roo Code, Aider, Continue, Cursor and Windsurf.",
  alternates: { canonical: "/harnesses" },
};

export default function HarnessesPage() {
  const harnesses = getAllHarnesses();
  const hc = getHarnessCompat();
  const counts = new Map<string, number>();
  for (const c of hc) if (c.freeStatus === "free") counts.set(c.harnessId, (counts.get(c.harnessId) ?? 0) + 1);

  const endpointLabels = (h: (typeof harnesses)[number]) =>
    [
      h.supportsCustomOpenaiEndpoint && "OpenAI endpoint",
      h.supportsAnthropicEndpoint && "Anthropic endpoint",
      h.supportsOpenrouterRouting && "OpenRouter",
    ].filter(Boolean) as string[];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Directory"
        title="Coding Harnesses"
        lede="Track which free models plug into each AI coding environment, and which endpoint styles each one accepts."
      />

      {harnesses.length === 0 ? (
        <EmptyState>No harnesses tracked yet.</EmptyState>
      ) : (
        <ul className="grid md:grid-cols-2 gap-x-8 border-t border-[var(--border)]">
          {harnesses.map((h) => {
            const eps = endpointLabels(h);
            return (
              <li key={h.id} className="border-b border-[var(--border)]">
                <Link href={`/harnesses/${h.id}`} className="row-link group flex gap-4 py-4 px-1">
                  <div className="min-w-0 flex-1">
                    <div className="display text-[20px] group-hover:underline underline-offset-4 decoration-1">{h.name}</div>
                    <p className="text-[13px] text-[var(--fg-dim)] line-clamp-2 mt-1">{h.description}</p>
                    <div className="mono text-[11px] text-[var(--fg-mute)] mt-2 uppercase tracking-[0.05em]">
                      {eps.length ? eps.join(" · ") : "No custom endpoint support recorded"}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="num text-[26px] leading-none font-medium">{counts.get(h.id) ?? 0}</div>
                    <div className="eyebrow !text-[10px] mt-1">Free models</div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
