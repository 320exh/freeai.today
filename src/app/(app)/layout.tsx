import Link from "next/link";
import { Nav, Wordmark } from "@/components/Nav";
import { DataBanner } from "@/components/DataBanner";
import { SkipLink } from "@/components/SkipLink";
import { getQuickSearchIndex } from "@/lib/queries";

const FOOTER_LINKS = [
  { href: "/free", label: "Free Right Now" },
  { href: "/models", label: "Models" },
  { href: "/providers", label: "Providers" },
  { href: "/harnesses", label: "Harnesses" },
  { href: "/best", label: "Best Free" },
  { href: "/compare", label: "Compare" },
  { href: "/changes", label: "Changes" },
  { href: "/api-docs", label: "API" },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const searchEntries = getQuickSearchIndex();

  return (
    <>
      <SkipLink />
      <Nav searchEntries={searchEntries} />
      <DataBanner />
      <main id="content" tabIndex={-1} className="flex-1 w-full mx-auto max-w-[1400px] px-4 sm:px-6 pt-7 pb-12">{children}</main>
      <footer className="border-t border-[var(--ink)] mt-6">
        <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 py-8 grid gap-6 md:grid-cols-[1fr_auto] md:items-start">
          <div className="flex flex-col gap-2 max-w-md">
            <Wordmark />
            <p className="text-[12.5px] text-[var(--fg-dim)] leading-relaxed">
              Community-curated free AI availability. Every entry carries a confidence level and a last-verified date —
              verify sources before relying on data.
            </p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 sm:grid-cols-4 gap-x-8 gap-y-1.5 text-[12.5px]">
            {FOOTER_LINKS.map((l) => (
              <Link key={l.href} href={l.href} className="text-[var(--fg-dim)] hover:text-[var(--fg)] link-quiet">
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </>
  );
}
