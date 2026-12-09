import { getVerificationQueue, getHarnessVerificationQueue, getRecentVerificationHistory, getAvailability, detectDataQualityIssues, getAllModels, getAllProviders, getAllHarnesses, getStaleCount, getLastCollectorRuns, STALE_THRESHOLD_DAYS, type QueueSeverity, type CollectorRunRow } from "@/lib/queries";
import { getDataQualityStats } from "@/lib/intelligence";
import { markVerified, adminVerifyRoute, adminVerifyHarnessCompat, adminRevertVerification, addAvailability, reportChange } from "@/lib/actions";
import { AccessBadge, ConfidenceBadge, EmptyState, Figure, FigureStrip, FreshnessBadge, PageHeader, SectionHead, Tag } from "@/components/ui";
import { ConfirmActionForm } from "@/components/ConfirmActionForm";
import { CONSECUTIVE_FAILURE_LIMIT, getCollectorHealthStatuses } from "@/lib/collector-health";
import { COLLECTOR_STALE_AFTER_MS } from "@/lib/collector-freshness";
import CollectorRunner from "@/components/CollectorRunner";
import { daysAgo } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Admin — Data Management",
  robots: { index: false, follow: false },
};

const ACCESS_OPTIONS = [
  "completely_free", "free_tier", "free_credits", "free_with_limits",
  "free_through_aggregator", "free_local", "temporarily_free", "community_unofficial", "direct_api",
];
const CONF_OPTIONS = ["verified", "likely", "unverified", "stale"];

// Next's <form action> expects (FormData) => void; our server actions return a
// result object. Cast keeps the JSX typing honest without changing the actions.
const act = (fn: (fd: FormData | Record<string, any>) => Promise<unknown>) =>
  fn as unknown as (fd: FormData) => void;

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const provider = typeof sp.provider === "string" ? sp.provider : undefined;
  const model = typeof sp.model === "string" ? sp.model : undefined;
  const severity = (typeof sp.severity === "string" ? sp.severity : "all") as QueueSeverity;

  const models = getAllModels();
  const providers = getAllProviders();
  const harnesses = getAllHarnesses();
  const harnessQueue = getHarnessVerificationQueue();
  const recentVerifications = getRecentVerificationHistory(50);
  const availabilityById = new Map(getAvailability().map((item) => [item.id, item]));
  const modelById = new Map(models.map((item) => [item.id, item]));
  const harnessById = new Map(harnesses.map((item) => [item.id, item]));
  const providerById = new Map(providers.map((item) => [item.id, item]));
  const queue = getVerificationQueue({ provider, model, severity });
  const issues = detectDataQualityIssues();
  const stale = getStaleCount();
  const runs = getLastCollectorRuns(10);
  const collectorHealth = getCollectorHealthStatuses();
  const dq = getDataQualityStats();

  const sevCounts = {
    critical: issues.filter((i) => i.severity === "critical").length,
    warning: issues.filter((i) => i.severity === "warning").length,
    info: issues.filter((i) => i.severity === "info").length,
  };

  return (
    <div className="flex flex-col gap-10">
      <PageHeader
        eyebrow="Admin"
        title="Data Management"
        lede="Maintain the database, verify freshness, and review the moderation queue."
      >
        <div className="notice" data-tone="ok">
          <strong>Auth enabled:</strong> This admin area is protected by HTTP Basic Auth (see <code className="mono">ADMIN_USERNAME</code>/<code className="mono">ADMIN_PASSWORD_HASH</code> env vars).
          All mutating actions and collector endpoints require valid credentials. The authenticated username is recorded as <code className="mono">verified_by</code>.
        </div>
      </PageHeader>

      <FigureStrip cols={5}>
        <Figure value={models.length} label="Models" />
        <Figure value={providers.length} label="Providers" />
        <Figure value={queue.length} label="Needs verify" tone="warn" />
        <Figure value={issues.filter((issue) => issue.severity !== "info").length} label="Actionable issues" tone="bad" />
        <Figure value={stale} label="Stale (30d+)" tone="alert" />
      </FigureStrip>

      {/* Verification queue */}
      <section className="flex flex-col gap-3">
        <form className="flex flex-wrap items-end gap-3" method="get">
          <div className="w-full"><SectionHead title="Verification Queue" desc="Sorted by urgency." count={queue.length} /></div>
          <label className="field-label w-full sm:w-auto">Provider
            <select name="provider" className="input w-full sm:w-auto" defaultValue={provider ?? ""}>
              <option value="">Any</option>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="field-label w-full sm:w-auto">Model
            <select name="model" className="input w-full sm:w-auto" defaultValue={model ?? ""}>
              <option value="">Any</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <label className="field-label">Severity
            <select name="severity" className="input" defaultValue={severity}>
              <option value="all">All</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
          </label>
          <button className="btn btn-primary" type="submit">Filter</button>
        </form>

        {queue.length === 0 ? (
          <EmptyState>Nothing in the queue for these filters.</EmptyState>
        ) : (
        <div className="sheet ruled overflow-hidden">
          {(
            queue.slice(0, 50).map((q) => (
              <details key={q.availabilityId} className="disclosure px-4 py-3">
                <summary className="flex items-center gap-x-3 gap-y-1 flex-wrap cursor-pointer list-none">
                  <span className="font-medium">{q.modelName}</span>
                  <span className="text-[12px] text-[var(--fg-dim)]">via {q.providerName}</span>
                  <AccessBadge type={q.accessType} short />
                  <ConfidenceBadge conf={q.confidence} />
                  <FreshnessBadge tier={q.freshness} />
                  <span className="text-[12px] text-[var(--fg-mute)] num">verified {daysAgo(q.lastVerifiedAt)}</span>
                  <span className="text-[12px] tone-text sm:ml-auto" data-tone="warn">{q.reason}</span>
                </summary>
                <ConfirmActionForm
                  action={act(adminVerifyRoute)}
                  className="mt-3 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 sheet bg-[var(--bg-inset)] p-3"
                  confirmMessage="Confirm this verification update?"
                  summaryFields={[
                    { name: "status", label: "Status", previousValue: q.status },
                    { name: "accessType", label: "Access type", previousValue: q.accessType },
                    { name: "confidence", label: "Confidence", previousValue: q.confidence },
                  ]}
                >
                  <input type="hidden" name="id" value={q.availabilityId} />
                  <label className="field-label">Status
                    <select name="status" className="input" defaultValue={q.status}>{["available", "limited", "degraded", "temporarily_free", "unavailable"].map((o) => <option key={o} value={o}>{o}</option>)}</select>
                  </label>
                  <label className="field-label">Access type
                    <select name="accessType" className="input" defaultValue={q.accessType}>{ACCESS_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                  </label>
                  <label className="field-label">Confidence
                    <select name="confidence" className="input" defaultValue={q.confidence}>{CONF_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                  </label>
                  <label className="field-label">Free quota value
                    <input name="freeQuotaValue" type="number" className="input" placeholder="e.g. 1500" />
                  </label>
                  <label className="field-label">Quota unit
                    <input name="freeQuotaUnit" className="input" placeholder="requests / dollars" />
                  </label>
                  <label className="field-label">Quota period
                    <input name="freeQuotaPeriod" className="input" placeholder="day / month / once" />
                  </label>
                  <label className="field-label">Expires (promo)
                    <input name="expiresAt" className="input" placeholder="YYYY-MM-DD" />
                  </label>
                  <label className="flex items-center gap-2 text-[13px] sm:col-span-2"><input type="checkbox" name="requiresPaymentMethod" /> Requires payment method</label>
                  <label className="flex items-center gap-2 text-[13px] sm:col-span-2"><input type="checkbox" name="paymentRequirementKnown" /> Payment requirement is evidenced (uncheck = unknown, shown as &ldquo;unknown&rdquo; not &ldquo;no card&rdquo;)</label>
                  <label className="field-label sm:col-span-2">Source URL
                    <input name="sourceUrl" className="input" placeholder="https://…" />
                  </label>
                  <label className="field-label sm:col-span-2">Notes
                    <input name="notes" className="input" placeholder="What changed / why" />
                  </label>
                  <div className="sm:col-span-2">
                    <button type="submit" className="btn btn-primary">Save verification</button>
                  </div>
                </ConfirmActionForm>
                <ConfirmActionForm
                  action={act(markVerified)}
                  className="mt-2"
                  confirmMessage={`Confirm quick verification?\nStatus: ${q.status} → ${q.status === "unavailable" ? "available" : q.status}\nConfidence: ${q.confidence} → verified`}
                >
                  <input type="hidden" name="id" value={q.availabilityId} />
                  <button type="submit" className="btn">Quick mark verified (no edits)</button>
                </ConfirmActionForm>
              </details>
            ))
          )}
        </div>
        )}
      </section>

      {/* Harness compatibility verification */}
      <section className="flex flex-col gap-3">
        <SectionHead
          title="Harness Compatibility Verification"
          desc={`Production-verified compatibility records are due again after ${STALE_THRESHOLD_DAYS} days.`}
          count={harnessQueue.length}
        />
        {harnessQueue.length === 0 ? (
          <EmptyState>All harness compatibility records have recent production verification.</EmptyState>
        ) : (
          <div className="sheet ruled overflow-hidden">
            {harnessQueue.slice(0, 50).map((compat) => {
              const modelRecord = modelById.get(compat.modelId);
              const harnessRecord = harnessById.get(compat.harnessId);
              const providerRecord = compat.providerId ? providerById.get(compat.providerId) : null;
              return (
                <details key={compat.id} className="disclosure px-4 py-3">
                  <summary className="flex items-center gap-x-3 gap-y-1 flex-wrap cursor-pointer list-none">
                    <span className="font-medium">{modelRecord?.name ?? compat.modelId}</span>
                    <span className="text-[12px] text-[var(--fg-dim)]">
                      with {harnessRecord?.name ?? compat.harnessId}
                    </span>
                    {providerRecord && (
                      <span className="text-[12px] text-[var(--fg-dim)]">via {providerRecord.name}</span>
                    )}
                    <ConfidenceBadge conf={compat.verificationConfidence} />
                    <Tag tone={compat.dataOrigin === "production" ? "ok" : "seed"}>
                      {compat.dataOrigin ?? "seed"}
                    </Tag>
                    <span className="text-[12px] text-[var(--fg-mute)] num sm:ml-auto">
                      verified {daysAgo(compat.lastVerifiedAt)}
                    </span>
                  </summary>
                  <ConfirmActionForm
                    action={act(adminVerifyHarnessCompat)}
                    className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end sheet bg-[var(--bg-inset)] p-3"
                    confirmMessage={`Confirm harness compatibility verification?\nConfidence: ${compat.verificationConfidence} → verified`}
                  >
                    <input type="hidden" name="id" value={compat.id} />
                    <label className="field-label">
                      Verification source URL
                      <input
                        name="sourceUrl"
                        type="url"
                        required
                        className="input"
                        defaultValue={compat.sourceUrl ?? ""}
                        placeholder="https://official-documentation.example/..."
                      />
                    </label>
                    <button type="submit" className="btn btn-primary">
                      Verify compatibility
                    </button>
                    <p className="text-[11.5px] text-[var(--fg-mute)] sm:col-span-2">
                      Saves verified production provenance and appends an audit entry with the previous and new values.
                    </p>
                  </ConfirmActionForm>
                </details>
              );
            })}
          </div>
        )}
        {harnessQueue.length > 50 && (
          <p className="text-[12px] text-[var(--fg-mute)]">Showing the first 50 of {harnessQueue.length} records.</p>
        )}
      </section>

      {/* Append-only verification history */}
      <section className="flex flex-col gap-3">
        <SectionHead
          title="Recent Verification History"
          desc="Reverts append a restoring entry; existing audit history is never edited or deleted."
          count={recentVerifications.length}
        />
        {recentVerifications.length === 0 ? (
          <EmptyState>No verification history has been recorded.</EmptyState>
        ) : (
          <div className="sheet ruled overflow-hidden">
            {recentVerifications.map((entry) => {
              const current = availabilityById.get(entry.availabilityId);
              const canRevert = Boolean(
                current &&
                entry.previousStatus &&
                entry.previousConfidence &&
                entry.newStatus &&
                entry.newConfidence &&
                current.status === entry.newStatus &&
                current.verificationConfidence === entry.newConfidence &&
                (entry.previousStatus !== entry.newStatus ||
                  entry.previousConfidence !== entry.newConfidence),
              );
              const summary =
                `Status: ${entry.newStatus ?? "unknown"} → ${entry.previousStatus ?? "unknown"}\n` +
                `Confidence: ${entry.newConfidence ?? "unknown"} → ${entry.previousConfidence ?? "unknown"}`;

              return (
                <div key={entry.id} className="disclosure px-4 py-3 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">
                      {entry.modelId ? modelById.get(entry.modelId)?.name ?? entry.modelId : entry.availabilityId}
                    </span>
                    <span className="text-[12px] text-[var(--fg-dim)]">
                      {entry.previousStatus ?? "unknown"} → {entry.newStatus ?? "unknown"} ·{" "}
                      {entry.previousConfidence ?? "unknown"} → {entry.newConfidence ?? "unknown"}
                    </span>
                    <span className="text-[11px] text-[var(--fg-mute)] sm:ml-auto">
                      {daysAgo(entry.verifiedAt)} · {entry.verifiedBy ?? "unknown actor"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="mono text-[10.5px] text-[var(--fg-mute)]">{entry.id}</span>
                    {canRevert ? (
                      <ConfirmActionForm
                        action={act(adminRevertVerification)}
                        className="inline-flex"
                        confirmMessage={`Append a revert for this verification?\n${summary}\nThis will preserve all existing history rows.`}
                      >
                        <input type="hidden" name="historyId" value={entry.id} />
                        <input type="hidden" name="confirmed" value="true" />
                        <button type="submit" className="btn btn-sm">
                          Revert to previous values
                        </button>
                      </ConfirmActionForm>
                    ) : (
                      <span className="text-[11px] text-[var(--fg-mute)]">
                        Not reversible: snapshot is incomplete or no longer current.
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {recentVerifications.length === 50 && (
          <p className="text-[12px] text-[var(--fg-mute)]">Showing the latest 50 verification entries.</p>
        )}
      </section>

      {/* Data quality findings */}
      <section className="flex flex-col gap-3">
        <SectionHead title="Data Quality · Findings" count={issues.length} />
        {issues.length === 0 ? (
          <EmptyState>No data-quality findings detected.</EmptyState>
        ) : (
          <div className="sheet ruled overflow-hidden">
            {issues.map((i, idx) => (
              <div key={idx} className="px-4 py-3 flex items-start gap-3">
                <span className="mt-0.5 shrink-0">
                  <Tag tone={i.severity === "critical" ? "bad" : i.severity === "warning" ? "warn" : "info"}>{i.severity}</Tag>
                </span>
                <div className="min-w-0">
                  <div className="text-[13px]"><span className="font-mono text-[11px] text-[var(--fg-mute)]">{i.entityId}</span> — {i.message}</div>
                  <div className="text-[11px] text-[var(--fg-mute)]">code: {i.code}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="text-[12px] text-[var(--fg-mute)]">
          <span className="num">Actionable: {sevCounts.critical + sevCounts.warning} · Critical {sevCounts.critical} · Warning {sevCounts.warning} · Informational {sevCounts.info}</span>
        </div>
        {sevCounts.info > 0 && (
          <p className="text-[12px] text-[var(--fg-mute)]">
            Informational findings such as unpublished quota limits remain visible here; they are not classified as contradictions or actionable alerts.
          </p>
        )}
      </section>

      {/* Data quality (transparency) */}
      <section className="flex flex-col gap-3">
        <SectionHead title="Data Quality · Transparency" />
        <p className="text-[13px] text-[var(--fg-dim)]">
          Per the evidence rule, &ldquo;unknown&rdquo; payment requirements must never render as &ldquo;no card&rdquo;. This panel shows coverage so gaps are visible.
        </p>
        <FigureStrip cols={4}>
          <Figure value={dq.totalFreeRoutes} label="Free routes" />
          <Figure value={dq.paymentRequirementKnown} label="Payment requirement known" tone="ok" />
          <Figure value={dq.paymentRequirementUnknown} label="Payment requirement UNKNOWN" tone="warn" />
          <Figure value={`${dq.coveragePct}%`} label="Payment req. coverage" tone="info" />
        </FigureStrip>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div className="sheet p-4 col-span-2 md:col-span-1">
            <div className="eyebrow mb-2">Freshness breakdown</div>
            {dq.byFreshness.map((f) => (
              <div key={f.tier} className="flex items-center justify-between text-[13px] py-0.5"><span>{f.label}</span><span className="num text-[var(--fg-mute)]">{f.count}</span></div>
            ))}
          </div>
          <div className="sheet p-4 col-span-2">
            <div className="eyebrow mb-2">Providers with unknown payment requirement</div>
            {dq.unknownByProvider.length === 0 ? (
              <div className="text-[13px] text-[var(--fg-dim)]">None — every free route has a known payment requirement. ✅</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {dq.unknownByProvider.map((p) => (
                  <Tag key={p.providerId} tone="warn">{p.providerName}: {p.unknownCount}</Tag>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Live collectors (administrative) */}
      <section className="flex flex-col gap-3">
        <SectionHead title="Live Collectors" desc="Administrative." />
        <div className="flex flex-col gap-2">
          <ul className="flex flex-wrap gap-2" aria-label="Collector scheduler health">
            {collectorHealth.map((status) => {
              const tone = status.state === "healthy" ? "ok" : status.state === "failing" ? "bad" : "warn";
              const label = status.state === "healthy"
                ? "Healthy"
                : status.state === "expiring"
                  ? "Expiring soon"
                  : status.state === "failing"
                    ? "Failing"
                    : "Stale";
              const evidenceCoverage = status.evidenceCoverage;
              const detail = status.consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT
                ? `Last ${status.consecutiveFailures} non-dry runs failed`
                : evidenceCoverage
                  ? `${evidenceCoverage.refreshedClaimCount}/${evidenceCoverage.requiredClaimCount} exact-ID claims refreshed · ` +
                    `${evidenceCoverage.missingClaimCount} missing · ${evidenceCoverage.staleClaimCount} stale · ` +
                    `${evidenceCoverage.unevaluatedClaimCount} unevaluated · ` +
                    `${evidenceCoverage.freshUnknownClaimCount} explicit unknown · ` +
                    `${evidenceCoverage.expiringSoonClaimCount} expire within 1 hour`
                  : status.id === "google"
                  ? `${status.refreshComplete ? "Complete evidence refresh" : "Incomplete evidence refresh"} ${status.lastRefreshAgeLabel} · ${status.refreshedClaimCount ?? 0}/${status.requiredClaimCount ?? 24} required claims`
                  : `Last successful run ${status.lastRefreshAgeLabel}`;

              return (
                <li key={status.id}>
                  <Tag tone={tone} title={detail}>
                    {status.name}: {label} · {status.lastRefreshAgeLabel}
                  </Tag>
                </li>
              );
            })}
          </ul>
          <p className="text-[11.5px] text-[var(--fg-mute)]">
            Stale after {COLLECTOR_STALE_AFTER_MS / 3_600_000} hours or incomplete exact-ID evidence; warns within one hour of evidence expiry; marked failing after{" "}
            {CONSECUTIVE_FAILURE_LIMIT} consecutive failed non-dry runs.
          </p>
        </div>
        <div className="notice" data-tone="ok">
          <strong>Administrative operation.</strong> Runs the OpenRouter, Gemini, and Groq collectors, which write rows with{" "}
          <code className="mono">data_origin = &apos;live_collector&apos;</code> (auto, confidence <em>likely</em> — not human-verified).
          Protected by HTTP Basic Auth — requires valid admin credentials. CLI execution bypasses HTTP auth.
        </div>

        <CollectorRunner />

        <h3 className="eyebrow mt-2">Last runs</h3>
        {runs.length === 0 ? (
          <EmptyState>No collector runs recorded yet.</EmptyState>
        ) : (
          <div className="sheet table-wrap scrollbar-thin">
            <table className="data-table num !text-[12.5px]">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>When</th>
                  <th className="r">Disc.</th>
                  <th className="r">Free</th>
                  <th className="r">+Routes</th>
                  <th className="r">−Routes</th>
                  <th className="r">+Models</th>
                  <th className="r">~Changed</th>
                  <th className="r">Err</th>
                  <th className="r">Warn</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r: CollectorRunRow) => {
                  const finished = r.finished_at ?? r.started_at;
                  const started = new Date(r.started_at).getTime();
                  const end = new Date(finished).getTime();
                  const durMs = Math.max(0, end - started);
                  const dur = durMs < 1000 ? `${durMs}ms` : `${(durMs / 1000).toFixed(1)}s`;
                  const statusTone = r.status === "success" ? "ok" : r.status === "partial" ? "warn" : "bad";
                  return (
                    <tr key={r.id}>
                      <td className="tone-text whitespace-nowrap" data-tone={statusTone}>{r.status}{r.dry_run ? " (dry)" : ""}</td>
                      <td className="text-[var(--fg-dim)] whitespace-nowrap">{daysAgo(r.started_at)}</td>
                      <td className="r">{r.models_discovered}</td>
                      <td className="r">{r.free_models}</td>
                      <td className="r">{r.free_routes_added}</td>
                      <td className="r">{r.free_routes_removed}</td>
                      <td className="r">{r.models_added}</td>
                      <td className="r">{r.models_changed}</td>
                      <td className={`r ${r.error_count ? "tone-text" : ""}`} data-tone={r.error_count ? "bad" : undefined}>{r.error_count}</td>
                      <td className="r">{r.warning_count}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="flex flex-col gap-3">
          <SectionHead title="Add free-access route" />
          <ConfirmActionForm
            action={act(addAvailability)}
            className="sheet p-4 flex flex-col gap-3"
            confirmMessage="Confirm adding a route with these values?"
            summaryFields={[
              { name: "status", label: "New status", previousValue: "(new route)" },
              { name: "accessType", label: "New access type", previousValue: "(new route)" },
            ]}
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="field-label">Model
                <select name="modelId" className="input" required>{models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </label>
              <label className="field-label">Provider
                <select name="providerId" className="input" required>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              </label>
              <label className="field-label">Access type
                <select name="accessType" className="input">{ACCESS_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
              </label>
              <label className="field-label">Status
                <select name="status" className="input">{["available", "limited", "degraded", "temporarily_free", "unavailable"].map((o) => <option key={o} value={o}>{o}</option>)}</select>
              </label>
              <label className="field-label">Free quota value
                <input name="freeQuotaValue" type="number" className="input" placeholder="e.g. 1500" />
              </label>
              <label className="field-label">Quota unit
                <input name="freeQuotaUnit" className="input" placeholder="requests / dollars" />
              </label>
            </div>
            <label className="field-label">Quota period
              <input name="freeQuotaPeriod" className="input" placeholder="day / month / once" />
            </label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="requiresPaymentMethod" /> Requires payment method</label>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="paymentRequirementKnown" defaultChecked /> Payment requirement evidenced</label>
            <label className="field-label">Source URL
              <input name="sourceUrl" className="input" placeholder="https://…" />
            </label>
            <button type="submit" className="btn btn-primary self-start">Add route</button>
          </ConfirmActionForm>
        </section>

        <section className="flex flex-col gap-3">
          <SectionHead title="Report a change" desc="Enters the moderation queue." />
          <form action={act(reportChange)} className="sheet p-4 flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="field-label">Entity ID
                <input name="entityId" className="input" placeholder="model__provider" required />
              </label>
              <label className="field-label">Change type
                <select name="fieldChanged" className="input">
                  {["status_change", "quota_change", "pricing_change", "removed", "added"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
            </div>
            <label className="field-label">New value / description
              <input name="newValue" className="input" placeholder="e.g. free tier reduced to 500/day" required />
            </label>
            <label className="field-label">Notes
              <textarea name="notes" className="input" rows={2} />
            </label>
            <label className="field-label">Source URL
              <input name="sourceUrl" className="input" placeholder="https://…" />
            </label>
            <button type="submit" className="btn btn-primary self-start">Submit report</button>
          </form>
          <p className="text-[12px] text-[var(--fg-mute)]">Reports enter the change history as <span className="tone-text" data-tone="warn">UNVERIFIED</span> until an admin confirms them.</p>
        </section>
      </div>
    </div>
  );
}
