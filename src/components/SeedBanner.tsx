export function SeedBanner() {
  return (
    <div role="note" data-tone="seed" className="border-b border-[var(--border)]" style={{ background: "var(--tone-bg)" }}>
      <div className="w-full mx-auto max-w-[1400px] px-4 sm:px-6 py-2 flex items-baseline gap-x-3 gap-y-1 flex-wrap text-[12.5px] text-[var(--fg-dim)] leading-relaxed">
        <span className="signal signal-strong mono uppercase text-[10.5px] tracking-[0.08em] font-semibold">Demo data</span>
        <span>
          This is a curated seed dataset to demonstrate the product. Free AI availability changes constantly — every
          entry carries a confidence level and last-verified date. Verify against the linked official source before relying on it.
        </span>
      </div>
    </div>
  );
}
