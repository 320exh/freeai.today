import Link from "next/link";

/** Shared 404 body, used inside the app shell and on the bare root 404. */
export function NotFoundContent() {
  return (
    <div className="flex flex-col gap-4 items-start pb-8 border-b border-[var(--ink)] max-w-2xl">
      <div className="eyebrow">Error 404</div>
      <h1 className="display text-[34px] sm:text-[44px]">Not found</h1>
      <p className="lede">
        We couldn&apos;t find that model, provider, or harness. It may have been removed, renamed, or never existed.
      </p>
      <div className="flex gap-2">
        <Link href="/models" className="btn btn-primary">Browse models</Link>
        <Link href="/" className="btn">Home</Link>
      </div>
    </div>
  );
}
