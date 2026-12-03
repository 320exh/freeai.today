import Link from "next/link";
import { Wordmark } from "@/components/Nav";
import { NotFoundContent } from "@/components/NotFoundContent";
import { SkipLink } from "@/components/SkipLink";

// Root 404 for unmatched URLs: rendered without the app shell, so it brings its own header.
export default function NotFound() {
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
        <NotFoundContent />
      </main>
    </>
  );
}
