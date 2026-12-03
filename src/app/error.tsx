"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Wordmark } from "@/components/Nav";
import { SkipLink } from "@/components/SkipLink";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  // Rendered without the app shell (this boundary replaces it), so it brings its own header.
  return (
    <>
      <SkipLink />
      <header className="border-b border-[var(--border)]">
        <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 h-[var(--header-h)] flex items-center">
          <Link href="/" aria-label="FreeAI.today home">
            <Wordmark />
          </Link>
        </div>
      </header>
      <main id="content" tabIndex={-1} className="flex-1 w-full mx-auto max-w-[1400px] px-4 sm:px-6 pt-7 pb-12">
        <div className="flex flex-col gap-4 items-start pb-8 border-b border-[var(--ink)] max-w-2xl">
          <div className="eyebrow">Error</div>
          <h1 className="display text-[34px] sm:text-[44px]">Something went wrong</h1>
          <p className="lede">
            This page hit an unexpected error. The data layer may be unavailable or a query failed. Try again, or head back to the dashboard.
          </p>
          {error.digest ? (
            <p className="text-[12px] text-[var(--fg-mute)] mono break-all">Reference: {error.digest}</p>
          ) : null}
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={() => reset()}>Try again</button>
            <Link href="/" className="btn">Home</Link>
          </div>
        </div>
      </main>
    </>
  );
}
