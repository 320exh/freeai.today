import { Wordmark } from "@/components/Nav";

export const dynamic = "force-dynamic";

export default function ConstructionPage() {
  return (
    <>
      <header className="border-b border-[var(--border)]">
        <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 h-[var(--header-h)] flex items-center justify-between gap-4">
          <Wordmark />
          <span className="eyebrow">Private preview</span>
        </div>
      </header>
      <main className="flex-1 flex items-start sm:items-center">
        <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 py-10 sm:py-16">
          <div className="max-w-[640px] border-t border-[var(--ink)] pt-5">
            <div className="eyebrow">Status · Under construction</div>
            <h1 className="display text-[40px] sm:text-[68px] !leading-[1.02] mt-4 mb-3.5">
              FreeAI
              <span className="mark ml-[1px] font-[family-name:var(--font-mono)] font-medium tracking-normal text-[0.42em] align-[0.55em]">
                .today
              </span>
            </h1>
            <p className="lede">This site is under construction. Check back soon.</p>
          </div>
        </div>
      </main>
      <footer className="border-t border-[var(--ink)]">
        <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 py-4">
          <span className="eyebrow">freeai.today</span>
        </div>
      </footer>
    </>
  );
}
