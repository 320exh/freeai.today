import Link from "next/link";
import { PageHeader, SectionHead } from "@/components/ui";

export const metadata = {
  title: "Public API",
  alternates: { canonical: "/api-docs" },
};

const ENDPOINTS: { method: string; path: string; desc: string }[] = [
  {
    method: "GET",
    path: "/api/models/free",
    desc: "All currently-free models with their routes. Supports filters: q, access, coding, vision, reasoning, toolCalling, openSource, provider, harness, noPayment, noSignup, minContext, sort.",
  },
  { method: "GET", path: "/api/models/{id}", desc: "Full detail for one model: routes, harness compatibility, sources, change history." },
  { method: "GET", path: "/api/providers", desc: "All providers and aggregators." },
  { method: "GET", path: "/api/providers/{id}/free-models", desc: "Free models currently available through a given provider." },
  { method: "GET", path: "/api/harnesses/{id}/free-models", desc: "Free models usable with a given coding harness." },
  { method: "GET", path: "/api/changes", desc: "Recent change-history entries (free-status changes). Use ?limit=N." },
];

function Path({ path }: { path: string }) {
  // Highlight {params} so the variable part of a route reads at a glance.
  const parts = path.split(/(\{[^}]+\})/g);
  return (
    <code className="mono text-[13px] break-all">
      {parts.map((p, i) =>
        p.startsWith("{") ? (
          <span key={i} className="text-[var(--fg-mute)]">
            {p}
          </span>
        ) : (
          <span key={i}>{p}</span>
        )
      )}
    </code>
  );
}

export default function ApiDocsPage() {
  return (
    <div className="flex flex-col gap-10 max-w-4xl">
      <PageHeader
        eyebrow="Developers"
        title="Public API"
        lede="Read-only public JSON endpoints. The production preview gate remains active; after preview access, these routes require no admin credentials and are rate-limited in production. Admin-only routes are not listed here."
      />

      <p className="text-[13px] text-[var(--fg-dim)]">
        Machine-readable contract:{" "}
        <Link href="/openapi.yaml" className="link">
          OpenAPI 3.1 specification
        </Link>
      </p>

      <section className="flex flex-col gap-3">
        <SectionHead title="Endpoints" count={ENDPOINTS.length} />
        <ul className="sheet ruled overflow-hidden">
          {ENDPOINTS.map((e) => (
            <li key={e.path} className="px-4 py-3.5 grid sm:grid-cols-[52px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
              <span className="tag self-start w-fit" data-tone="ok">
                {e.method}
              </span>
              <div className="min-w-0 flex flex-col gap-1">
                <Path path={e.path} />
                <p className="text-[13px] text-[var(--fg-dim)] leading-relaxed">{e.desc}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHead title="Example" desc="Free coding models usable with OpenCode." />
        <div className="rounded-[var(--radius)] overflow-hidden border border-[var(--border-strong)]">
          <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg-elev2)] flex items-center gap-3 flex-wrap">
            <span className="tag" data-tone="ok">GET</span>
            <code className="mono text-[12.5px] break-all">/api/models/free?harness=opencode&amp;coding=true&amp;vision=false</code>
          </div>
          <pre className="mono text-[12px] leading-relaxed bg-[var(--bg-inset)] p-4 overflow-x-auto scrollbar-thin text-[var(--fg-dim)]">{`{
  "count": 12,
  "models": [
    { "id": "deepseek-chat", "name": "DeepSeek V3 (Chat)",
      "bestAccessType": "free_tier", "bestStatus": "available",
      "routes": [ { "providerName": "DeepSeek", "accessType": "free_tier", ... } ] }
  ]
}`}</pre>
        </div>
        <p className="text-[13px] text-[var(--fg-dim)]">
          Live tester:{" "}
          <Link href="/models?harness=opencode&coding=true" className="link">
            open the models page with filters
          </Link>{" "}
          <span aria-hidden>→</span>
        </p>
      </section>
    </div>
  );
}
