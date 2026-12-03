"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { QuickSearch } from "@/components/QuickSearch";
import type { QuickSearchEntry } from "@/lib/quick-search";
import { getHorizontalScrollEdges, type HorizontalScrollEdges } from "@/lib/nav-scroll";

const LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/free", label: "Free Right Now" },
  { href: "/models", label: "Models" },
  { href: "/providers", label: "Providers" },
  { href: "/harnesses", label: "Harnesses" },
  { href: "/compare", label: "Compare" },
  { href: "/best", label: "Best Free" },
  { href: "/changes", label: "Changes" },
  { href: "/api-docs", label: "API" },
];

export function Wordmark() {
  return (
    <span className="inline-flex items-baseline font-[family-name:var(--font-display)] text-[19px] font-semibold tracking-[-0.02em] leading-none">
      FreeAI
      <span className="mark ml-[1px] font-[family-name:var(--font-mono)] text-[13px] font-medium tracking-normal py-[2px]">.today</span>
    </span>
  );
}

export function Nav({ searchEntries }: { searchEntries: QuickSearchEntry[] }) {
  const path = usePathname();
  const isActive = (href: string) => (href === "/dashboard" ? path === "/dashboard" : path.startsWith(href));
  const mobileNav = useRef<HTMLElement>(null);
  const [scrollEdges, setScrollEdges] = useState<HorizontalScrollEdges>({
    canScrollLeft: false,
    canScrollRight: false,
  });

  // Keep the active tab visible in the horizontally scrolling mobile strip.
  useEffect(() => {
    const strip = mobileNav.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!strip || !active) return;
    strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }, [path]);

  useEffect(() => {
    const strip = mobileNav.current;
    if (!strip) return;
    const navStrip = strip;

    let frame = 0;
    function updateEdges() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = getHorizontalScrollEdges(navStrip.scrollLeft, navStrip.scrollWidth, navStrip.clientWidth);
        setScrollEdges((current) =>
          current.canScrollLeft === next.canScrollLeft &&
          current.canScrollRight === next.canScrollRight
            ? current
            : next,
        );
      });
    }

    navStrip.addEventListener("scroll", updateEdges, { passive: true });
    window.addEventListener("resize", updateEdges);
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updateEdges);
    resizeObserver?.observe(navStrip);
    updateEdges();

    return () => {
      cancelAnimationFrame(frame);
      navStrip.removeEventListener("scroll", updateEdges);
      window.removeEventListener("resize", updateEdges);
      resizeObserver?.disconnect();
    };
  }, []);

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]">
      <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 h-[var(--header-h)] flex items-stretch gap-6">
        <Link href="/" className="flex items-center shrink-0" aria-label="FreeAI.today home">
          <Wordmark />
        </Link>
        <nav aria-label="Primary" className="hidden lg:flex items-stretch -mb-px">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`nav-link ${isActive(l.href) ? "active" : ""}`}
              aria-current={isActive(l.href) ? "page" : undefined}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center">
          <QuickSearch entries={searchEntries} />
        </div>
      </div>
      <nav
        ref={mobileNav}
        aria-label="Primary"
        className="lg:hidden relative flex items-stretch h-10 overflow-x-auto px-2 border-t border-[var(--border)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {LINKS.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className={`nav-link ${isActive(l.href) ? "active" : ""}`}
            aria-current={isActive(l.href) ? "page" : undefined}
          >
            {l.label}
          </Link>
        ))}
        {scrollEdges.canScrollLeft && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7"
            style={{ background: "linear-gradient(to right, var(--bg), transparent)" }}
          />
        )}
        {scrollEdges.canScrollRight && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7"
            style={{ background: "linear-gradient(to left, var(--bg), transparent)" }}
          />
        )}
      </nav>
    </header>
  );
}
