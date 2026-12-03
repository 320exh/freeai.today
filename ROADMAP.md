# FreeAI.today — Product & Engineering Roadmap (Proposal)

## Purpose

This document proposes 33 improvements for the public **freeai.today** website. Each one is
new: it is not part of the current in-progress redesign, and it is not already in the code.
The goal is a site whose answer to "is this model free right now?" stays trustworthy, easy to
find, accessible and safe to operate.

> **Approval is item-specific.** Items marked approved below may be implemented only within
> their recorded scope. Nothing here approves deployment, production data changes or production
> configuration changes.

### Ground rules for every item

- **Scope.** This covers the freeai.today codebase only. A change that would touch a shared
  server, reverse proxy, DNS, CDN or other shared infrastructure stops for owner review first.
- **Preview gate.** `src/middleware.ts` gates the whole site behind a temporary
  construction/preview screen (`matcher: ["/:path*"]`). The owner has approved one narrow
  exception: unauthenticated `GET` access to the six public JSON APIs listed in item 20.
  Every other route and method stays gated; this does not approve a general gate change or
  any CDN/shared-infrastructure change. Other public effects remain gated until separately
  approved.
- **No secrets.** Items describe mechanisms only. No credentials, keys or private production
  details belong in this file or in the work it leads to.

### How facts are marked

- **Verified** — confirmed by reading this repository (paths are cited) on 2026-12-02.
- **Assumption** — plausible but not confirmed from the repository. Confirm it before or
  during the work.
- The local `data/freeai.db` is a development copy. Row counts quoted from it are examples
  only and say nothing about production.

### Baseline (verified)

- Next.js 16.3 App Router, React 19, Tailwind v4, single SQLite file via `node:sqlite`
  (`src/lib/db.ts`). Reads go through `src/lib/queries.ts` / `src/lib/intelligence.ts`;
  writes go through `src/lib/actions.ts` and `src/lib/collectors/dbSink.ts`.
- Four collectors (OpenRouter, Gemini, Groq, SambaNova Cloud) are registered with
  `npm run collect:all`. SambaNova uses its live catalog only when `SAMBANOVA_API_KEY` is
  configured; otherwise it uses an explicitly labeled frozen documentation snapshot. A
  mass-removal guard and timeout/retry logic exist in `src/lib/collectors/run.ts` and
  `src/lib/collectors/openrouter.ts`.
- Public routes: `/dashboard`, `/free`, `/models`, `/models/[id]`, `/providers`,
  `/providers/[id]`, `/harnesses`, `/harnesses/[id]`, `/best`, `/compare`, `/changes`,
  `/api-docs`. Admin: `/admin`. JSON API under `/api/*` (see `API.md`).
- Tests: Vitest, Node environment, library-level only (`src/lib/__tests__/`, 24 files).
  CI (`.github/workflows/ci.yml`) runs test, typecheck and lint.
- Public API rate limiting exists (`src/lib/rate-limit.ts`); failed admin authentication has
  a separate process-local limiter (item 21).

### Priority and effort key

- **P0** — correctness, safety or data-integrity risk. Do first.
- **P1** — high user or operator value. Next.
- **P2** — valuable, can wait.
- **Effort:** **S** ≈ ≤1 day · **M** ≈ 2–5 days · **L** ≈ 1–2+ weeks (rough, single engineer).

---

## Theme A — Data quality & freshness

### 1. Public "last collected" freshness indicator

- **Problem.** Visitors cannot see when live data was last refreshed. `DataBanner`
  (`src/components/DataBanner.tsx`) shows live and seed route counts but no timestamp. Run
  times from `collector_runs` appear only on `/admin` (`src/app/(app)/admin/page.tsx`). If
  the hourly collector silently stops, the public site keeps looking current. *(Verified.)*
- **Proposal.** Add a small read-only query: the latest successful `finished_at` per
  collector. Show "Live data last collected N min/h ago" in `DataBanner`, per provider. When
  the age passes a set threshold (for example 6 h), switch the banner to a warning tone.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Must not expose error messages or run internals publicly; show
  only timestamps and provider names. Choose the threshold to match the hourly schedule.
- **Acceptance criteria.**
  - Banner shows a per-collector "last collected" age that comes from `collector_runs`.
  - The banner changes to a warning state when the newest success is older than the
    threshold; a unit test covers this.
  - No `error_message` or `summary` content appears on public pages.
- **Status.** Complete — the public banner shows the latest fully successful, non-dry-run
  collection time per provider, warning at six hours or when live data has no recorded
  successful run. The query exposes only provider names and completion timestamps. Tests cover
  age formatting, threshold behavior, latest-success selection, and detail redaction. Browser
  checks at 1280px and 390px confirmed fresh/stale states, no overflow, and no console errors.
  Full suite (358 tests), typecheck, lint (0 errors; 56 warnings), build, and
  `git diff --check` passed.

### 2. Automated source-link liveness checker

- **Problem.** Every claim rests on `sources` URLs. The schema has `last_checked_at`,
  `last_changed_at` and `reliability` (`src/lib/db.ts`), but nothing checks that the URLs
  still resolve. `detectContradictions()` flags `missing_source` but not a broken source.
  Link rot quietly weakens the site's evidence. *(Verified.)*
- **Proposal.** Add a CLI collector-style job (`npm run check:sources`, with a dry-run
  mode) that sends rate-limited `HEAD` requests (falling back to `GET`) to each source URL.
  It records `last_checked_at` and the outcome through a sink, never directly. Add a
  `broken_source` issue type to `detectContradictions()` and the admin queue.
- **Priority / Effort.** P1 / M
- **Dependencies / risks.** Some sites block automated requests or rate-limit them, so
  treat 403/429 as "unknown", not "broken". Keep request volume low and use a generic
  user-agent. Scheduling it in production needs owner approval.
- **Acceptance criteria.**
  - The dry run lists each source with its status and writes nothing.
  - A real run updates `last_checked_at` only through the sink layer, with tests.
  - A URL that fails twice in a row (404/410/DNS) shows up as `broken_source` on `/admin`.
  - 403 and 429 responses never produce a `broken_source` flag.
- **Status.** Complete — added the opt-in `npm run check:sources` command with sequential,
  rate-limited HEAD checks, ranged-GET fallback, redirect and public-IP validation, and an
  additive source-health migration. Results are written only by `DbSourceCheckSink`; dry runs
  still check links but do not record outcomes. Two consecutive 404/410 or definitive DNS
  failures add an admin `broken_source` warning; 403/429 and other uncertain responses reset
  the streak. Nine focused tests cover classification, throttling, safe redirects, persistence,
  timeouts, and dry runs. The admin warning was browser-checked at 1280px and 390px with no
  overflow or console errors. Full suite (367 tests), typecheck, lint (0 errors; 56 warnings),
  build, CLI help, and `git diff --check` passed. No network checks were run and no production
  scheduling was added.

### 3. Cross-process cache invalidation without a service restart

- **Problem.** `buildFreeAccessRoutes()` caches routes in process memory
  (`src/lib/intelligence.ts`). The collector runs as a separate process, so the web cache
  goes stale. Today the workaround is to restart the web service after every successful
  collection (`DEPLOY.md` §6, §12.3). That causes an hourly restart and a brief availability
  dip, and the design breaks if the restart step is ever skipped. *(Verified.)*
- **Proposal.** Before serving from cache, compare a cheap database change signal with the
  value stored next to the cache. Candidates are SQLite `PRAGMA data_version`, which changes
  when another connection commits, or the latest `collector_runs.finished_at`. Rebuild when
  it differs. Keep `invalidateRouteCache()` for in-process writes.
- **Priority / Effort.** P1 / M
- **Dependencies / risks.** *Assumption:* `PRAGMA data_version` behaves as documented through
  `node:sqlite`'s `DatabaseSync`; prove it in a test first. Removing the restart step from
  the scheduler unit is a production configuration change and needs owner approval. Keep the
  restart until the new mechanism has been shown to work.
- **Acceptance criteria.**
  - A test writes from a second connection and shows that the next
    `buildFreeAccessRoutes()` call returns fresh data without `force`.
  - The check costs at most one lightweight query per call (measured in a test or benchmark).
  - `DEPLOY.md` documents that the restart becomes optional. The restart is removed only
    after the owner approves it.
- **Status.** Complete — `buildFreeAccessRoutes()` compares SQLite `PRAGMA data_version`
  before returning its process-local cache and rebuilds after another connection commits;
  explicit in-process invalidation remains. A file-backed regression test uses separate web
  and collector connections, confirms a newly committed route appears without `force`, and
  measures exactly one version query per call. `DEPLOY.md` documents that a restart is optional
  for cache freshness; the reference restart remains, and changing a deployed unit still needs
  owner approval. Full suite (368 tests), typecheck, lint (0 errors; 56 warnings), disposable-DB
  production build, and `git diff --check` passed.

### 4. Harness-compatibility verification workflow

- **Problem.** Compatibility records (`model_harness_compatibility`) can only come from
  seed data. `src/lib/actions.ts` has no action to verify or edit them, and `/admin`
  verifies availability routes only. In the local dev database all 47 compatibility rows are
  `data_origin = 'seed'`. So `/harnesses/[id]` can never show human-verified data.
  *(Verified for the code; the production row state is an assumption.)*
- **Proposal.** Add an `adminVerifyHarnessCompat` server action protected by
  `requireAdmin()`. It updates confidence, `last_verified_at` and `source_url`, and appends
  `change_history` in the same way as `adminVerifyRoute`. Expose it as a queue section on
  `/admin`.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** It needs an audit trail like `verification_history`. Either
  reuse `change_history` or add a table through the additive `MIGRATIONS` array, not a
  destructive migration.
- **Acceptance criteria.**
  - The action rejects requests without admin credentials (tests mirror
    `actions-auth.test.ts`).
  - Each verification appends a history row with the old and new values.
  - `/harnesses/[id]` shows a verified badge for promoted rows.
- **Status.** Complete — added the admin-authenticated `adminVerifyHarnessCompat` action,
  requiring a valid HTTP(S) evidence URL and transactionally updating confidence, provenance,
  verification date, and source while appending old/new values to `change_history`. The admin
  queue shows seed, unverified, stale, or otherwise due records; harness detail pages show the
  source link and verified badge for eligible rows. Tests cover authentication, invalid URLs,
  queue promotion, provenance and the append-only audit record. Full suite (402 tests),
  typecheck, lint (0 errors; 55 warnings), sanitized Webpack production build, and
  `git diff --check` passed. Local browser checks at 1280px and 390px confirmed the queue and
  expanded verification form render without horizontal overflow or console errors.

### 5. "Ending soon" view for time-limited free offers

- **Problem.** `availability.expires_at` and the `temporarily_free` status exist, but the
  expiry date shows only on a single model page (`src/app/(app)/models/[id]/page.tsx`,
  "Free until"). Users cannot see which free offers end soon across the whole catalog.
  *(Verified.)*
- **Proposal.** Add an "Ending soon (next 14 days)" section to `/dashboard`, and an
  `expiring=14` filter to `/free` and `GET /api/models/free`, driven by `expires_at`.
- **Priority / Effort.** P2 / S
- **Dependencies / risks.** Coverage of `expires_at` may be sparse. Show an honest empty
  state instead of hiding the section.
- **Acceptance criteria.**
  - Routes with `expires_at` inside the window are listed in date order. Expired routes are
    excluded.
  - The API filter is documented in `API.md` and covered by a route test.
- **Status.** Complete — added a date-ordered “Ending soon” dashboard section with an honest
  empty state, `expiring=14` filtering on `/free` and `GET /api/models/free`, and documented
  the API parameter in `API.md` and OpenAPI. Four focused tests cover date-window boundaries,
  expired/out-of-window exclusion, dashboard ordering, `/free` filtering, and API filtering/
  ordering. Full suite (406 tests), typecheck, lint (0 errors; 55 warnings), production build,
  and `git diff --check` passed. Local browser checks at 1280×900 and 390×844 confirmed the
  empty state, filter URL update, no horizontal overflow, and no console errors. Preview gate
  unchanged; no production access or deployment.

### 6. A fourth live collector, chosen by the owner

- **Problem.** Only three providers are collected live. All other routes depend on seed
  data, which the site itself labels as demo. *(Verified: `src/lib/collectors/registry.ts`,
  `DataBanner`.)*
- **Proposal.** The owner picks one provider that has an official, machine-readable or
  stable documentation source for its free tier. Implement its collector to the full
  12-point contract in `COLLECTORS.md` (official source, normalization, provenance,
  idempotency, removal detection, dry run, tests, run history).
- **Priority / Effort.** P2 / L
- **Dependencies / risks.** Which provider qualifies is an **open question**. Do not assume
  free-tier terms; verify them against the provider's official documentation first. Any new
  API key goes only into server environment configuration, never into the repository.
- **Acceptance criteria.**
  - The collector passes every checklist item in `COLLECTORS.md` with tests.
  - It is registered in `registry.ts` and runs inside `collect:all` with failure isolation.
  - Its dry run writes nothing. A second identical run reports zero changes.
- **Status.** Complete — the owner selected SambaNova after the official-source comparison in
  `reports/roadmap-item-6-provider-shortlist.md`. The collector intersects SambaNova's
  authenticated `/v1/models` catalog with the official Free Tier rate-limit table; only
  explicitly listed models qualify. It records RPM, RPD, and TPD without treating TPD as TPM
  or inventing per-token prices, retains official model/catalog/rate-limit provenance, and
  describes the Preview/evaluation-only, non-production restriction. It has a strict
  fail-closed source parser, safe removal/reactivation behavior, dry-run and snapshot modes,
  and is registered in the CLI, admin runner, health registry, and `collect:all`. Fourteen
  focused tests cover parsing, normalization, quotas, failures, provenance, idempotency,
  changes, removal/reactivation, dry-run, and run history. No provider API request, real
  credential, production access, deployment, commit, or push was used.

---

## Theme B — Discovery & user experience

### 7. Compare page loads the full catalog (fix silent truncation)

- **Problem.** `CompareClient` (`src/components/CompareClient.tsx`) calls
  `fetch("/api/models/free")` with no `limit`, and the endpoint defaults to 50 results
  (`src/app/api/models/free/route.ts`). There is no paging, so any free model beyond the
  first 50 can never be selected on `/compare`, and the page gives no warning. The local dev
  database already holds 54 models. *(Code behavior verified; the production model count is
  unknown.)*
- **Proposal.** Load the compare picker's data server-side through `queries.ts` and pass it
  as props, or page through the API until `total` is reached. Show the loaded count against
  the total.
- **Priority / Effort.** P0 / S
- **Dependencies / risks.** It overlaps with item 8; do this one first. Keep the payload
  small (only the fields the picker needs).
- **Acceptance criteria.**
  - With more than 50 free models in the test database, every model can be selected.
  - A test or e2e check covers the truncation case.
- **Status.** Complete — `/compare` now loads all free models through a server query and
  passes only picker fields to the client; it displays loaded/total counts. A regression test
  rendered 85 selectable models and confirmed an item beyond the first 50 was present.
  Focused test, typecheck, lint, and production build passed. Local browser checks at 1280px
  and 390px selected model 59, showed the comparison, and found no horizontal overflow or
  console errors.

### 8. Shareable compare URLs

- **Problem.** The compare selection lives only in React state (`useState` in
  `CompareClient.tsx`). A comparison cannot be bookmarked, shared or restored after a
  reload. *(Verified.)*
- **Proposal.** Sync the selected IDs to the query string (for example
  `/compare?ids=a,b,c`, at most 6) and read them back on load. Ignore unknown IDs.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Depends on item 7 so that every ID can be resolved. Validate IDs
  against the loaded set; never reflect raw input into the page.
- **Acceptance criteria.**
  - Opening a URL with valid IDs pre-selects those models. Unknown or extra IDs are dropped.
  - Changing the selection updates the URL without adding a history entry for every toggle.
- **Status.** Complete — compare selection is derived from `?ids=` and validated against the
  loaded catalog; unknown, duplicate, and over-six IDs are removed. Selection changes use the
  App Router-supported native `history.replaceState`, preserving unrelated query parameters
  without adding history entries. Tests cover URL parsing, preselection, and the six-model
  cap. Browser checks at 390px and 1280px confirmed selection restore after reload, invalid-ID
  cleanup, stable history length across toggles, no horizontal overflow, and no console errors.
  Full suite (370 tests), typecheck, targeted lint, production build, and `git diff --check`
  passed. The route and preview gate are unchanged.

### 9. Change feed (RSS/Atom) for `/changes`

- **Problem.** Users who want to know when a model becomes free or stops being free have to
  revisit `/changes` by hand. Watchlists are listed as not implemented (`ARCHITECTURE.md`,
  "Known limitations"), and the codebase has no feed. *(Verified.)*
- **Proposal.** Add `/changes/feed.xml`, an Atom feed of the newest categorized changes from
  `getCategorizedChanges()`. It accepts the existing `cat`, `prov` and `model` filters, so
  per-model feeds come for free. This gives a subscribe option without user accounts.
- **Priority / Effort.** P1 / M
- **Dependencies / risks.** **Gate: owner approval required** — the feed sits behind the
  preview gate until the owner approves public exposure. The feed must include only data
  that `/changes` already shows publicly.
- **Acceptance criteria.**
  - The feed validates as Atom. Entries link to the matching model or provider pages.
  - Filters behave the same as on `/changes`. Tests cover escaping of titles and notes.
  - No change to `src/middleware.ts` without explicit owner sign-off.
- **Status.** Complete — added the dynamic `/changes/feed.xml` Atom route using the same
  newest 200 categorized changes shown by `/changes`. It supports `cat`/`prov`/`model` and
  the JSON API's long filter aliases, escapes XML text and attributes, drops invalid
  timestamps, links to model/provider detail pages, and sends `private, no-store`. Five route
  tests cover Atom structure, matching links, filter behavior, escaping, and invalid dates.
  A local request against a disposable database returned a parseable Atom document with nine
  entries. Full suite (375 tests), typecheck, lint (0 errors; 56 warnings), production build,
  and `git diff --check` passed. `src/middleware.ts` and the preview gate are unchanged; the
  feed remains behind the gate pending owner approval for public exposure.

### 10. Pagination for the changes archive

- **Problem.** `/changes` renders `getChanges(200)` (`src/app/(app)/changes/page.tsx`). Past
  200 rows, history cannot be reached from the UI, even though `GET /api/changes` supports
  `offset`. With hourly collection the log keeps growing. *(Verified.)*
- **Proposal.** Add cursor or offset pagination ("Older changes →") that keeps the existing
  `cat`, `prov` and `model` filters. Apply the filters in SQL instead of after the fetch.
- **Priority / Effort.** P2 / S
- **Dependencies / risks.** Filtering after a fixed fetch would give pages of uneven length.
  Move the filter predicates into the query.
- **Acceptance criteria.**
  - Every `change_history` row can be reached through paging with filters applied.
  - Page boundaries are stable and tested (no duplicates or gaps).
- **Status.** Complete — `/changes` now pages 50 matching history rows at a time with
  deterministic `detected_at`/ID ordering, SQL category/provider/model filters, preserved
  filters in navigation, and explicit range/page counts. `GET /api/changes` now applies its
  filters before `limit`/`offset` and reports the matching total; `API.md` and OpenAPI describe
  the pagination contract. Tests cover every category against the canonical classifier,
  filtered and unfiltered page boundaries, and API offsets. Full suite (411 tests), typecheck,
  lint (0 errors; 55 existing warnings), disposable-DB production build, and
  `git diff --check` passed. Browser checks with 64 local history rows at 1280×900 and
  390×844 confirmed filters persist across pages, page 2 returns rows 51–55 of 55, no overflow,
  and no console errors.

### 11. Copy-ready harness setup snippets

- **Problem.** Model and harness pages say a route is compatible, but users still have to
  work out the configuration themselves. No page offers a snippet or copy action (no
  clipboard or snippet code in `src/app` or `src/components`). The data needed already
  exists: `availability.api_format`, `custom_endpoint_url`, and the harness
  `supports_custom_openai_endpoint` and `auth_methods` fields. *(Verified.)*
- **Proposal.** On `/models/[id]` and `/harnesses/[id]`, render a per-route setup block
  built **only** from stored fields: endpoint, API format, model ID, and auth method as a
  placeholder like `<YOUR_API_KEY>`. Add a copy button. When a field is unknown, show
  "unknown — check the source" instead of guessing.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Wrong snippets would hurt trust. Show the route's verification
  confidence next to each snippet and link the source. Never include real credentials.
- **Acceptance criteria.**
  - Snippets are produced by a pure, unit-tested function from stored fields.
  - Missing fields give an explicit "unknown" and never invented values.
  - The copy button works with the keyboard and announces success to screen readers.
- **Status.** Complete — added per-compatibility setup references to model and harness pages,
  generated only from stored API format, endpoint, model ID, auth method, and API-key
  requirement. Missing values say “unknown — check the source”; snippets use only the
  `<YOUR_API_KEY>` placeholder, with confidence and evidence links beside each block. The
  copy control is keyboard-operable and announces success or a manual-copy fallback through a
  polite live region. Three pure-function tests cover populated, missing, no-key, and escaped
  values. Full suite (414 tests), typecheck, lint (0 errors; 55 existing warnings), disposable-
  DB production build, and `git diff --check` passed. Browser checks on both detail pages at
  1280×900 and 390×844 confirmed the reference content, keyboard copy announcement, no
  horizontal overflow, and no console errors.

### 12. Site-wide quick search

- **Problem.** Search (`q`) exists only inside the `/models` and `/free` filters
  (`src/components/FilterBar.tsx`). No search spans models, providers and harnesses
  together, and there is no keyboard shortcut. *(Verified.)*
- **Proposal.** Add a search box in `Nav` (opened with `/`) that searches model, provider
  and harness names and IDs, groups the results by type, and jumps to the detail page.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Keep it as a server query or a small prebuilt index; do not ship
  the whole graph to the client. Follow the combobox accessibility pattern.
- **Acceptance criteria.**
  - Search finds entities of all three types. Keyboard-only use works (open, arrow keys,
    Enter, Esc).
  - The results list has correct ARIA combobox semantics (checked by item 30's accessibility
    checks).
- **Status.** Complete — added a `/`-shortcut catalog dialog that searches model, provider,
  and harness names/IDs, groups ranked results, and navigates to encoded detail routes. The
  server sends only each entity's ID, name, and type; the client index excludes the rest of
  the data graph. Five tests cover matching, grouping, ranking, URL encoding, minimal index
  fields, and combobox/listbox relationships. Browser checks at 1280×900 and 390×844 verified
  shortcut open, keyboard focus cycling, arrow/Enter selection, Escape close and focus return,
  model and harness destinations, no horizontal overflow, and no console errors. Full suite
  (419 tests), typecheck, lint (0 errors; 55 warnings), disposable-DB production build, and
  `git diff --check` passed. Automated axe checks remain part of item 30, which still needs
  approval for new dev dependencies; the preview gate is unchanged.

---

## Theme C — Accessibility & responsive behavior

### 13. Skip-to-content link

- **Problem.** The sticky header has up to nine navigation links plus a data banner before
  `<main>` (`src/app/(app)/layout.tsx`, `src/components/Nav.tsx`). There is no skip link,
  so keyboard and screen-reader users tab through all of it on every page. *(Verified: no
  skip link in `src/`.)*
- **Proposal.** Add a visually hidden "Skip to content" link that becomes visible on focus,
  as the first focusable element, targeting `<main id="content">`.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Keep it out of the redesign's visual scope: hidden until
  focused.
- **Acceptance criteria.**
  - The first Tab press on any `(app)` page shows the link. Activating it moves focus to
    main content.
  - It works on error and not-found pages that use their own shell.
- **Status.** Complete — the shared `(app)` shell and standalone error/404 shells place a
  focusable “Skip to content” link before their headers and target `<main id="content"
  tabindex="-1">`. The link remains visually hidden until focused. Three tests cover its
  target and both standalone shells. Local browser checks at 1280px and 390px confirmed the
  first Tab reveals it, Enter moves focus to `main`, and there is no horizontal overflow; the
  root 404 also passed the keyboard check. Full suite (378 tests), typecheck, lint (0 errors;
  56 warnings), production build, and `git diff --check` passed. The preview gate is unchanged.

### 14. Announce filter and result-count changes to assistive tech

- **Problem.** Toggling filters in `FilterBar` or picking models in `CompareClient` changes
  the result set without any announcement. The codebase has no `aria-live` region.
  Screen-reader users get no feedback that results changed. *(Verified.)*
- **Proposal.** Add a polite live region that announces "N models match" after filter
  navigation, and "X of 6 selected" on `/compare`.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Avoid repeated announcements; announce once per settled change.
- **Acceptance criteria.**
  - A screen reader (NVDA or VoiceOver) announces the count once per filter change.
  - The live region exists in the DOM before the first change, which reliable announcement
    requires.
- **Status.** Complete — the client filter bar renders a persistent polite, atomic status
  region with the server-computed model or free-route result count, and compare selection
  changes update a matching region. Tests verify the initial region, singular/plural counts,
  route wording and compare selection. Local browser checks confirmed each region existed
  before interaction and changed once after one settled update; checked desktop filtering and
  mobile comparison at 390px with no overflow or console errors. Full suite (381 tests),
  typecheck, lint (0 errors; 56 warnings), production build, and `git diff --check` passed.

### 15. Overflow affordance for the mobile navigation strip

- **Problem.** Under `lg`, the nine primary links sit in a horizontally scrolling strip
  with the scrollbar hidden (`[scrollbar-width:none]` in `Nav.tsx`). Off-screen
  destinations such as "Changes" and "API" give no visual hint that they exist.
  *(Verified.)*
- **Proposal.** Add edge-fade indicators that appear only when the strip can scroll in that
  direction, or move lower-traffic links into a "More" disclosure.
- **Priority / Effort.** P2 / S
- **Dependencies / risks.** Coordinate with the redesign's visual language. Respect
  `prefers-reduced-motion`.
- **Acceptance criteria.**
  - At 375 px wide, a user can tell that more links exist without scrolling first.
  - Every link stays reachable by touch and by keyboard.
- **Status.** Complete — added static, aria-hidden edge fades to the mobile navigation strip.
  A small scroll-state helper and scroll/resize/`ResizeObserver` listeners show only the fade
  for a direction with remaining content; the fades do not animate, so reduced-motion users
  see the same affordance without motion. Three unit tests cover fit/start/middle/end and
  subpixel boundaries. Browser checks at 375×812 confirmed the forward fade at the start,
  both fades mid-strip, only the backward fade at the end, all nine links remain keyboard
  focusable, and the off-screen API destination can be reached after scrolling. No page
  overflow or console errors. Focused tests, typecheck, targeted lint, production build, and
  `git diff --check` passed.

### 16. Forced-colors (Windows High Contrast) support

- **Problem.** Freshness, confidence and status are shown with tone tokens and background
  colors (`src/app/globals.css`, `FRESHNESS_COLORS` in `src/lib/format.ts`). There are no
  `@media (forced-colors: active)` rules, so in high-contrast mode the badges may lose their
  boundaries and the meaning carried by color. *(No forced-colors rules: verified. Actual
  rendering: assumption — check it.)*
- **Proposal.** Audit badges, pills, the `.mark` highlight and focus rings in forced-colors
  mode. Add borders and system-color fallbacks so each state stays distinct through text and
  outline, not color alone.
- **Priority / Effort.** P2 / S
- **Dependencies / risks.** Test on Windows with a high-contrast theme. Emulating it in
  Chromium DevTools is a reasonable first pass.
- **Acceptance criteria.**
  - Every freshness, confidence and status badge is readable and outlined in forced-colors
    mode.
  - Focus indicators stay visible.
- **Status.** Complete — added system-color tokens and forced-colors rules for badges,
  notices, links, highlights, and focus outlines. Visible status/freshness/confidence labels
  remain intact, while compact status icons use distinct fill/border patterns rather than
  relying only on color. Two tests cover visible labels and the status-specific icon hook.
  Chromium forced-colors emulation at 1280×900 and 390×844 verified system-color outlines,
  all six status icon patterns, a visible keyboard focus ring, no mobile horizontal overflow,
  and no console errors. Full suite (424 tests), typecheck, lint (0 errors; 55 warnings),
  disposable-DB production build, and `git diff --check` passed. This is an emulation pass,
  not a manual Windows High Contrast theme audit.

---

## Theme D — Performance & reliability

### 17. SQLite WAL mode and busy timeout

- **Problem.** The web server and the hourly collector are separate processes writing to and
  reading from the same SQLite file. `src/lib/db.ts` sets no `journal_mode` and no
  `busy_timeout`. With SQLite's default rollback journal and no busy timeout, a page read
  during a collector write can fail at once with "database is locked". *(Missing pragmas
  verified. Whether this has happened in production: unknown.)*
- **Proposal.** On connection, set `PRAGMA journal_mode = WAL` and a modest
  `PRAGMA busy_timeout` (for example 5000 ms) in both the web and CLI code paths.
- **Priority / Effort.** P0 / S
- **Dependencies / risks.** WAL adds `-wal` and `-shm` files next to the database. Backups
  (item 18) and any file-copy procedure must account for them. Not for network
  filesystems. `:memory:` tests are unaffected.
- **Acceptance criteria.**
  - A test confirms both pragmas are applied on a file-backed connection.
  - A concurrency test (writer transaction plus parallel reader) passes without
    `SQLITE_BUSY`.
  - `DEPLOY.md` notes the extra files.
- **Status.** Complete — the shared connection factory applies WAL and a 5-second busy
  timeout for file-backed databases, covering both web and collector processes. A temporary
  file-backed regression test verifies both settings on two app connections and confirms a
  reader snapshot remains available while the other connection commits. Full suite (347
  tests), typecheck, lint (0 errors), production build, and `git diff --check` passed.

### 18. Consistent backup and restore tooling with a restore drill

- **Problem.** The whole product state, including the immutable verification history, lives
  in one SQLite file. The repository has no backup or restore script, and the docs have no
  backup procedure (`scripts/` has `collect-all.ts`, `deploy-smoke.ts` and
  `cloudflare.ps1` only). *(Verified for the repository. Whether production has
  out-of-band backups: unknown.)*
- **Proposal.** Add `npm run db:backup`, which uses SQLite's online backup (or
  `VACUUM INTO`) to write a timestamped, consistent copy, and `npm run db:restore -- <file>`,
  which validates the schema and refuses to overwrite without an explicit flag. Document a
  restore drill.
- **Priority / Effort.** P0 / M
- **Dependencies / risks.** Choosing where backups are stored off-host, how long they are
  kept, and running anything on the production host all need owner approval. Backups contain
  admin usernames in `verified_by`; treat them as sensitive.
- **Acceptance criteria.**
  - A backup taken while a write is in progress opens and passes `PRAGMA integrity_check`.
  - Restore rejects a file with a mismatched schema, and never overwrites without
    `--force`.
  - A test round-trips seed data through backup and restore.
- **Status.** Complete — added timestamped `db:backup` and validated `db:restore` commands
  using SQLite `VACUUM INTO`. Restore stages the replacement, checks integrity/schema, and
  requires `--force` to replace an existing database. Automated tests cover a backup during
  an uncommitted write, incompatible schema rejection, and seeded-data round-trip. Full suite
  (351 tests), typecheck, lint (0 errors), production build, and CLI help checks passed.
  Off-host storage, retention, scheduling, and production runs remain out of scope.

### 19. Minimal health endpoint

- **Problem.** Liveness can only be checked by fetching full pages or the API
  (`scripts/deploy-smoke.ts`), which costs real work and does not separate "process up" from
  "data stale". There is no `/api/health`. *(Verified.)*
- **Proposal.** Add `GET /api/health`, returning `{ ok, db: "ok"|"error",
  lastCollectorSuccessAgeMinutes }` with `Cache-Control: no-store`. No versions, paths or
  error text. Make the smoke test use it.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** **Gate: owner approval required** — the gate blocks every
  non-admin `/api/*` path in production, so the endpoint stays gated unless the owner
  approves an exemption. Until then it is usable from the host itself or with preview
  access.
- **Acceptance criteria.**
  - It returns 200 with `db: "ok"` on a healthy database, and 503 when the database cannot
    be read (tested).
  - The response holds no secrets, file paths or stack traces.
- **Status.** Complete — added a dynamic, Node-runtime `GET /api/health` that reads the latest
  successful non-dry-run collection time without seeding or exposing collector details. It
  returns the agreed minimal payload with `Cache-Control: no-store`, and a generic 503 payload
  when SQLite cannot be read. The deploy smoke check validates the response and skips it when
  the unchanged preview gate returns 401; `DEPLOY.md` documents this. Middleware tests confirm
  the health path remains gated. Full suite (384 tests), typecheck, lint (0 errors; 56
  warnings), production build, and `git diff --check` passed. No production check or gate
  change was made.

### 20. HTTP caching for public GET API responses

- **Problem.** Every public JSON endpoint is `force-dynamic` and sends no `Cache-Control`
  or `ETag` (only `src/middleware.ts` sets cache headers). Because the data changes about
  hourly, each repeated request rebuilds and resends the full payload. *(Verified.)*
- **Proposal.** Add a short `Cache-Control: public, max-age=60, stale-while-revalidate=300`
  and a weak `ETag` computed from a data version (see item 3) to the public GET routes.
  Answer `If-None-Match` with 304.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Owner approval is limited to app-level public caching and
  unauthenticated `GET` access for the six endpoints named in this item. Every other path and
  method remains behind the preview gate. No CDN, edge-cache or shared-cache configuration is
  in scope.
- **Acceptance criteria.**
  - Repeating a request with `If-None-Match` returns 304 when the data is unchanged (tested).
  - While gated, responses are never marked `public`.
- **Status.** Complete - the six approved GET routes now set
  `Cache-Control: public, max-age=60, stale-while-revalidate=300` and a weak SHA-256 body
  ETag; matching `If-None-Match` requests return 304. Middleware exempts only those exact
  GET paths from the preview challenge, while retaining their rate limit. Other routes and
  methods stay gated, and gate responses are not publicly cacheable. Unit, API-contract,
  middleware, and browser tests pass; browser coverage confirms all six endpoints return
  cacheable 200/304 responses without preview credentials. No CDN or shared-cache configuration
  was changed.

---

## Theme E — Admin workflows & operational safety

### 21. Throttle and log failed admin authentication

- **Problem.** Failed Basic Auth attempts against `/admin`, `/api/admin/*` and
  `/api/verification-queue` are unlimited and unlogged. `DEPLOY.md` §10 item 5 records this
  as open, and `src/middleware.ts` deliberately skips rate limiting on admin paths.
  *(Verified.)*
- **Proposal.** Reuse `RateLimiter` (`src/lib/rate-limit.ts`) with a separate, stricter
  limiter keyed on client IP for failed admin attempts only, for example 10 failures per
  15 minutes, then 429 with `Retry-After`. Emit one structured log line per failure (IP,
  path, timestamp — never the submitted credentials).
- **Priority / Effort.** P0 / M
- **Dependencies / risks.** Keep the existing `Sec-Fetch-Mode` prompt-suppression behavior
  (`DEPLOY.md` §13). Successful logins must not consume the budget. Single-process limiter
  only, as documented in `rate-limit.ts`.
- **Acceptance criteria.**
  - After N failures the next attempt gets 429 even with valid credentials, until the
    window passes (tested with an injected clock).
  - Log lines never contain the Authorization header or password material (tested).
  - Existing middleware and auth tests still pass.
- **Status.** Complete — added a separate process-local limit of 10 failed admin attempts per
  client IP per 15 minutes. `/admin`, protected admin APIs, and missing API credentials share
  the limit; valid admin logins do not consume it. Excess attempts return 429 with
  `Retry-After`. Structured logs contain only event, IP, path, and timestamp (plus retry
  duration for throttles), never credentials. The preview gate and fetch-prompt suppression
  are unchanged. Middleware/rate-limit tests passed (37 focused); full suite (355), typecheck,
  lint (0 errors; 56 existing warnings), production build, and `git diff --check` passed.

### 22. Collector staleness check for scheduler monitoring

- **Problem.** `collect:all` exits non-zero only when a run fails. If the timer stops
  firing, nothing fails, so nothing alerts. The smoke test checks that the timer exists, not
  whether recent runs succeeded. *(Verified: `DEPLOY.md` §5, §12.3; `scripts/deploy-smoke.ts`.)*
- **Proposal.** Add `npm run collect:health`, which exits non-zero when any registered
  collector's newest successful run is older than a threshold or its last K runs all failed.
  Add a matching smoke-test check. Show the same status as a badge on the `/admin`
  "Live Collectors" panel.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Shares its query with item 1. Wiring it into a host monitor or
  notifier is a production change that needs owner approval.
- **Acceptance criteria.**
  - Exit codes: 0 when healthy, non-zero when stale or repeatedly failing, each tested with
    fixture runs.
  - Output names the collector and how old its data is, with no secrets.
- **Status.** Complete — `REGISTERED_COLLECTORS` is shared by the sequential `collect:all`
  runner and the read-only `npm run collect:health` check. Health uses the same latest-success
  query and six-hour threshold as item 1, ignores dry runs, and exits non-zero when any
  collector has no recent success or its last three non-dry runs failed. Partial runs break
  the failure streak. The CLI names each collector and last-success age without exposing
  run details; deployment smoke uses the same logic, and `/admin` shows Healthy, Stale, and
  Failing badges. `DEPLOY.md` documents the check and leaves host-monitor scheduling for owner
  approval. Fixture tests cover all states, boundaries, redaction, and exit codes; local CLI
  fixtures verified 0 for healthy and 1 for repeated failures. Full suite (387 tests),
  typecheck, lint (0 errors; 56 warnings), production build, and `git diff --check` passed.
  Local browser checks with synthetic SQLite history at 1280×900 and 390×844 showed each
  status with no overflow or console errors. No production smoke check or monitor was run or
  configured; the preview gate was not changed.

### 23. Confirmation and revert for admin verification actions

- **Problem.** Admin forms on `/admin` (`adminVerifyRoute`, `markVerified`,
  `addAvailability`) apply as soon as they are submitted, with no confirmation step. There
  is no way to undo a mistaken verification except entering a corrective one by hand.
  *(Verified.)*
- **Proposal.** Add a confirmation summary (old → new values) before high-impact changes
  such as status → unavailable or confidence → verified. Add a "Revert" action on
  `verification_history` entries that *appends* a new verification restoring the previous
  values, keeping the history immutable.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** A revert must never delete or rewrite history rows
  (`DATA_VERIFICATION.md` immutability rule). Revert is a mutation and needs
  `requireAdmin()`.
- **Acceptance criteria.**
  - Reverting appends new `verification_history` and `change_history` rows, and the live row
    matches the earlier values (tested).
  - No existing history row changes (tested by row count and content).
- **Status.** Complete - `/admin` shows the recent verification snapshot and requires explicit
  browser confirmation before reverting. The server action independently requires admin auth,
  verifies the snapshot is still current, then transactionally restores status/confidence and
  appends both verification and change-history rows. Tests cover authorization, confirmation,
  stale-state rejection, restored values, and unchanged prior history. No production data or
  deployment change was made.

---

## Theme F — API, documentation & discoverability

### 24. Stop leaking internal error detail in responses

- **Problem.** Seven public and admin API routes return `detail: String(err)` on a 500 (for
  example `src/app/api/models/free/route.ts`, `src/app/api/changes/route.ts`,
  `src/app/api/providers/route.ts`). `src/app/error.tsx` also prints `error.message` on the
  page. Raw error text can reveal SQL, file paths or internals. *(Verified.)*
- **Proposal.** Return a generic `{ error, requestId }` to clients and log the full error on
  the server (see item 31). In `error.tsx`, show `error.digest` instead of the message.
- **Priority / Effort.** P0 / S
- **Dependencies / risks.** Keep the existing `{ error: "..." }` shape that `API.md`
  documents, so clients don't break.
- **Acceptance criteria.**
  - A forced database error yields a 500 body without stack, SQL or path text (route tests,
    extending `models-route-error-handling.test.ts`).
  - The error page shows no raw message.
- **Status.** Complete — API 500 handlers now log the underlying error server-side and return
  a generic error with a request ID; provider/harness async failures are caught, and the app
  error boundary shows only the digest. Regression tests, the full suite (346 tests),
  typecheck, lint (0 errors), and desktop/mobile forced-failure page checks passed. The
  forced database failure produced the expected 500; the browser also logged hydration
  errors during that simulated failure.

### 25. Reconcile security and API docs with the code

- **Problem.** The docs contradict each other and the code:
  - `API.md` says server actions "are **not authenticated** yet", but every action calls
    `requireAdmin()`.
  - `DATA_VERIFICATION.md` says `GET /api/admin/collect/*` needs "no auth required", while
    `CONTRIBUTING.md` says it requires Basic Auth.
  - Collector identity lists name only OpenRouter and Gemini.
  - The `/admin` and collector-endpoint descriptions predate the preview gate.

  Wrong security docs lead to wrong operational decisions. *(Verified.)*
- **Proposal.** Make one document the single source for the security surface and link to it
  from the others. Add a lightweight test that greps the docs for known-stale phrases, so the
  contradictions cannot come back.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** Documentation only. Do not describe secrets or private
  infrastructure.
- **Acceptance criteria.**
  - Every protected surface is described the same way in all docs and matches
    `src/middleware.ts` and route code.
  - The doc-consistency test fails if "not authenticated yet" appears again.
- **Status.** Complete — added `SECURITY.md` as the canonical access model for the production
  preview gate, admin routes/actions, collector provenance, and rate limits; linked it from
  `README.md`, `API.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `DATA_VERIFICATION.md`, and
  `DEPLOY.md`. Corrected stale auth claims, the optional `ADMIN_USERNAME` description, and the
  `/api-docs` explanation of preview access. Added a regression test for known-stale phrases
  and required protected surfaces/collector identities. Updated the deployment smoke check to
  recognize the no-index construction page as safely withholding `/admin` when unauthenticated.
  Focused auth/docs tests (60) and full suite (390) passed; typecheck, lint (0 errors; 55
  warnings), Webpack production build in a sanitized temp copy, and `git diff --check` passed.
  Local-only admin responses and `/api-docs` at 1280×900 and 390×844 confirmed expected
  preview/admin copy, no overflow, and no console errors. No middleware or gate change,
  production smoke check, deployment, or production access was made.

### 26. OpenAPI description and contract tests for the public API

- **Problem.** The API is documented only in prose (`API.md`, `/api-docs`). Integrators have
  no machine-readable schema, and nothing stops the `ModelView` wire shape
  (`src/lib/api.ts`) from drifting away from the docs. *(Verified.)*
- **Proposal.** Write `openapi.yaml` for the six public GET endpoints and serve it next to
  `/api-docs`. Add Vitest contract tests that validate real responses from the seeded
  in-memory database against the schema.
- **Priority / Effort.** P1 / M
- **Dependencies / risks.** A schema validator would be a new dev dependency; get owner
  approval or use a minimal hand-rolled check. Admin endpoints stay out of the public spec.
- **Acceptance criteria.**
  - The spec passes OpenAPI validation.
  - Contract tests fail if a serialized field is renamed or removed without updating the
    spec.
- **Status.** Complete — added `/openapi.yaml` under `public/`, as an OpenAPI 3.1.0
  JSON-compatible YAML document for the six read-only public GET endpoints; admin routes are
  excluded. Linked it from `API.md` and `/api-docs`. Dependency-free regression tests check
  the document's OpenAPI structure and references, strictly validate the schema shapes against
  real seeded in-memory responses from all six handlers, and cover the three detail-route 404s.
  Full suite (393 tests), typecheck, lint (0 errors; 55 warnings), Webpack production build in
  a sanitized temp copy, and `git diff --check` passed. Local browser checks at 1280×900 and
  390×844 confirmed the spec link and successful `/openapi.yaml` fetch, no overflow, and no
  console errors. Unauthenticated local requests to both `/api-docs` and `/openapi.yaml`
  remained on the no-index construction screen. No dependency or gate change was made.

### 27. Fix canonical, robots and sitemap correctness (prepared, inactive while gated)

- **Problem.** Several crawl signals are wrong *(all verified)*:
  - The root `layout.tsx` sets `alternates.canonical: "/"`, and no page overrides it, so
    every page declares the homepage as its canonical URL.
  - `robots.ts` says it indexes only verified entity pages, but its `allow` list includes
    `"/"` (which matches everything) and every entity regardless of data origin.
  - `sitemap.ts` lists `/dashboard` but not `/free` or `/api-docs`, and has no
    `lastModified`.
  - `/models` and `/dashboard` have no page `metadata`.
- **Proposal.** Give each page its own canonical URL. Make robots and sitemap derive from
  the same route list, with an explicit, tested policy for seed-only entities. Add
  `lastModified` from the latest verification or change. Add page metadata where missing.
- **Priority / Effort.** P1 / S
- **Dependencies / risks.** **Gate: owner approval required** — while the gate is active,
  the construction page's `noindex` must stay authoritative. These fixes only matter, and
  should only be relied on, after an owner-approved launch.
- **Acceptance criteria.**
  - Each indexable page emits a self-referencing canonical (tested via metadata output).
  - Sitemap and robots come from one shared list. A test asserts the seed-only policy.
  - Construction-gate behavior is unchanged (existing `middleware.test.ts` passes).
- **Status.** Complete (prepared; public crawl signals remain gated) — removed the inherited
  homepage canonical and added self-canonicals and metadata to indexable pages. Robots and the
  sitemap share one route list; entity pages require recent, explicitly verified production
  data, while seed-only pages are excluded and marked noindex. `lastModified` comes from the
  newest related verification/change, including availability-ID records. Tests cover canonical
  metadata, seed/production eligibility, shared route output and update timestamps. Middleware
  tests and local requests confirmed unauthenticated robots/sitemap paths still show the
  noindex construction gate. Full suite (399 tests), typecheck, lint (0 errors; 55 warnings),
  sanitized Webpack build, and `git diff --check` passed. No gate change, deployment or
  production access was made.

### 28. Social-share metadata and structured data

- **Problem.** No page defines Open Graph or Twitter metadata or JSON-LD (no `openGraph` or
  `ld+json` in `src/`). Shared links to model pages render without a title card or
  description preview. *(Verified.)*
- **Proposal.** Add `openGraph` and `twitter` metadata in the existing `generateMetadata`
  functions on `/models/[id]`, `/providers/[id]` and `/harnesses/[id]`. Generate a simple
  text-based OG image through the App Router's `opengraph-image` convention. Add minimal
  JSON-LD (`WebSite`, `BreadcrumbList`).
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Check the installed Next.js 16 docs in
  `node_modules/next/dist/docs/` for the current metadata and OG image APIs before building.
  OG images must not show seed data as "verified". Only useful after an owner-approved
  launch.
- **Acceptance criteria.**
  - Detail pages emit `og:title`, `og:description` and `og:image`. JSON-LD validates in a
    structured-data validator.
  - OG images include the freshness label for the model's best route.
- **Status.** Complete (prepared; public effects remain behind the existing preview gate) —
  model, provider, and harness detail metadata now emits Open Graph and large-card Twitter
  titles/descriptions, with generated PNG images from the installed Next.js image convention.
  Model previews carry the best-route freshness label, including “Seed / Demo” rather than
  implying verification. Added `WebSite` JSON-LD globally and ordered `BreadcrumbList`
  data on all three detail types; JSON-LD is escaped against script injection. Tests cover
  metadata, schema structure, safe serialization, and seed freshness wording. Local browser
  checks confirmed both image tags and successful PNG responses for model/provider/harness
  pages, both schema blocks, and no horizontal overflow at 1280×900 and 390×844; no console
  errors on the final browser pass. Full suite (428 tests), typecheck, lint (0 errors; 55
  warnings), disposable-DB production build, and `git diff --check` passed. The preview gate
  and crawl policy were not changed; no production access or deployment occurred.

---

## Theme G — Testing, observability & maintainability

### 29. Run a production build in CI [x]

- **Problem.** CI runs only `npm test`, typecheck and lint (`.github/workflows/ci.yml`).
  Errors that appear only in `next build`, such as server/client boundary violations,
  metadata or route-config mistakes, or prerender failures, reach `main` and are found only
  during a deploy. *(Verified.)*
- **Proposal.** Add a `build` job (`npm ci && npm run build`, Node 24, `contents: read`)
  with an ephemeral `FREEAI_DB_PATH`.
- **Priority / Effort.** P0 / S
- **Dependencies / risks.** The build may need placeholder, non-secret environment values;
  never put real secrets in CI. Keep least-privilege permissions.
- **Acceptance criteria.**
  - A pull request that breaks `next build` fails CI.
  - The job uses no repository secrets.
- **Status.** Complete — `.github/workflows/ci.yml` now has a separate Node 24 build job
  with `contents: read` and `FREEAI_DB_PATH` under `runner.temp`. YAML parsed successfully;
  local `npm run build` passed with a temporary database (Node 26.7.0).

### 30. Browser end-to-end smoke tests with automated accessibility checks

- **Problem.** All 24 test files are library-level and run in a Node environment
  (`vitest.config.ts`: `environment: "node"`, `src/**/*.test.ts`). No test renders pages,
  exercises `FilterBar` or `CompareClient`, checks the preview-gate flow in a real browser,
  or catches accessibility regressions. *(Verified.)*
- **Proposal.** Add Playwright tests against `next start` with a seeded temporary database.
  Cover every public route (renders, no console errors), the gate (construction page →
  unlock prompt) using only local test values, a filter round-trip, compare, and
  `@axe-core/playwright` checks with zero serious or critical violations. Run in CI.
- **Priority / Effort.** P1 / L
- **Dependencies / risks.** New dev dependencies need owner approval. Test credentials must
  be generated test values kept in test fixtures, never production values.
- **Acceptance criteria.**
  - The suite runs headless in CI in under about 5 minutes.
  - It fails on a page crash, a console error, or a new serious accessibility violation.
  - Gate tests pass without any real passcode or admin secret.
- **Status.** Complete - added Playwright and `@axe-core/playwright`, a guarded disposable-DB
  seeder, and a CI job that installs Chromium, builds the app, and runs the browser suite with
  a local-only preview passcode. Coverage checks all 12 public pages in light and dark schemes
  for uncaught browser errors and serious/critical axe violations; it also audits the
  construction gate and verifies all six public APIs return unauthenticated cacheable 200/304
  responses. Filter URL round-trip and shareable compare selection are covered. Axe findings
  led to higher-contrast muted text and removal of opacity from old change values. All six
  browser tests pass; the full suite (444 tests), typecheck, lint (0 errors; 53 warnings),
  production build, and `git diff --check` pass. No real credentials, production access, or
  deployment were used.

### 31. Structured server logging with request IDs

- **Problem.** Server-side logging is ad hoc `console.warn` and `console.error`
  (`src/middleware.ts`, `src/app/error.tsx`, the collector CLI). There is no request ID, so
  a user-visible failure cannot be matched to a log line. `DEPLOY.md` §13 notes that the
  absence of request-level logs left residual uncertainty during the August incident.
  *(Verified.)*
- **Proposal.** Add a tiny logger in `src/lib` that writes one-line JSON (level, msg,
  requestId, route, durationMs) to stdout. Middleware assigns an `x-request-id`, and
  API/error responses echo it (see item 24). Redact `authorization` and `cookie` by default.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Application-level only. Changing proxy access logging is shared
  infrastructure and out of scope without owner review. Avoid logging personal data beyond
  what the rate limiter already handles.
- **Acceptance criteria.**
  - Every API response carries `x-request-id`, and the same ID appears in that request's
    log line.
  - A test proves `authorization` and `cookie` values never reach the output.
- **Status.** Complete — added a shared JSON logger with sensitive-field redaction and
  request-duration logging. Middleware replaces client-supplied IDs with a fresh UUID, forwards
  it to handlers, echoes it on responses, and logs API responses it rejects; all API handlers
  log method, status, route, duration, and the same ID. API failures retain their internal
  details in structured server logs while returning the existing generic response. Tests cover
  response/log correlation, middleware forwarding and rejection paths, all six public API
  contracts, protected API handlers, and authorization/cookie redaction. `SECURITY.md` documents
  log fields and correlation; `DEPLOY.md` clarifies that application logs do not replace proxy
  access logs. Full suite (433 tests), typecheck, lint (0 errors; 55 existing warnings),
  disposable-DB production build, and `git diff --check` passed. Preview gate and production
  infrastructure were unchanged; no production access or deployment occurred.

### 32. Pin the Node engine and align type definitions

- **Problem.** `package.json` has no `engines` field and the repository has no
  `.nvmrc` or `.node-version`. Requirements are stated only in prose: README says 22.5+,
  CI uses 24, and production is documented on 24. `@types/node` is `^20`, which lags the
  runtime APIs used (`node:sqlite`, with a local shim in `src/types/node-sqlite.d.ts`).
  *(Verified.)*
- **Proposal.** Add `"engines": { "node": ">=24" }` (or the owner-chosen floor), an `.nvmrc`,
  and move `@types/node` to the matching major. Remove the local `node:sqlite` shim if the
  upgraded types cover it.
- **Priority / Effort.** P2 / S
- **Dependencies / risks.** Upgrading type packages can show new type errors; fix them in
  the same change. Do not change the deployed runtime as part of this item.
- **Acceptance criteria.**
  - `npm ci` warns on an unsupported Node version.
  - Typecheck passes with the aligned `@types/node`. CI uses the same version as `.nvmrc`.
- **Status.** Complete — declared Node `>=24` in `package.json`, pinned the major in
  `.nvmrc`, and made every CI job use `node-version-file: .nvmrc`. Updated `@types/node` to
  `^24` (lockfile resolves 24.19.4), removed the local `node:sqlite` shim now covered by
  upstream declarations, and aligned README/deployment prerequisites. `npm ci` passed on
  Node 26.7.0; typecheck, all 433 tests, lint (0 errors; 55 warnings), disposable-DB build,
  and `git diff --check` passed. No deployed runtime or production environment was changed.

### 33. Retire the `no-explicit-any` suppressions

- **Problem.** `eslint-suppressions.json` holds about 140 suppressed
  `@typescript-eslint/no-explicit-any` violations across 22 files, the largest in
  `src/lib/queries.ts` (30), `src/lib/collectors/run.ts` (12) and `src/lib/actions.ts` (10).
  `any` in the read and write trust boundary hides shape mistakes between database rows and
  the wire types. *(Verified.)*
- **Proposal.** Burn the suppressions down file by file, starting with production code
  (`queries.ts`, `actions.ts`, `dbSink.ts`, `db.ts`). Use typed row interfaces and
  `unknown` with narrowing. Run `npm run lint:prune` after each step.
- **Priority / Effort.** P2 / M
- **Dependencies / risks.** Changes should be behavior-neutral. Keep each pull request
  small and covered by existing tests.
- **Acceptance criteria.**
  - Production `src/lib` files have zero suppressed `no-explicit-any` entries.
  - The total suppression count is cut by at least 75%. All tests pass unchanged.
- **Status.** Complete — replaced suppressed `any` usage in production `src/lib` with typed
  SQLite rows and `unknown`-based narrowing, including provider catalog parsing. The suppression
  inventory is 32 entries, down from about 140 (77% reduction), with none in production
  `src/lib`. Added parser regression tests. All 436 tests, typecheck, lint (0 errors; 53
  warnings), disposable-database production build, and `git diff --check` passed.

---

## Suggested sequencing summary

| Phase | Focus | Items |
|---|---|---|
| **Phase 0 — Safety & correctness (P0)** | Fix verified correctness and safety gaps before adding features. | 7 Compare truncation · 17 SQLite WAL/busy timeout · 18 Backup & restore · 21 Admin auth throttling · 24 Error-detail leakage · 29 Build in CI |
| **Phase 1 — Trust, operability & access (P1)** | Make freshness visible, catch silent failures, close accessibility basics, firm up the API contract. | 1 Last-collected indicator · 2 Source-link checker · 3 Cache invalidation · 8 Shareable compare · 9 Change feed* · 13 Skip link · 14 Live announcements · 19 Health endpoint* · 22 Collector staleness check · 25 Docs reconciliation · 26 OpenAPI + contracts · 27 Canonical/robots/sitemap* · 30 E2E + accessibility tests |
| **Phase 2 — Depth & polish (P2)** | Broaden data coverage and discovery, refine admin ergonomics, reduce maintenance debt. | 4 Harness verification · 5 Ending soon · 6 Fourth collector · 10 Changes pagination · 11 Setup snippets · 12 Quick search · 15 Mobile nav affordance · 16 Forced colors · 20 API HTTP caching* · 23 Confirm & revert · 28 Social metadata/JSON-LD · 31 Structured logging · 32 Node engine pin · 33 Lint suppressions |

* Gate: owner approval is required before any public effect not explicitly approved in item 20;
  item 20's six GET API exceptions do not change the rest of the preview gate.

**Recommended order inside phases**

1. **Start with 29, then 24 and 17.** A build check in CI protects every later change. 24
   and 17 are small and independent.
2. **Next 7, 18 and 21.** 7 comes before 8. 18 should account for 17's WAL files.
3. **In Phase 1, build 1 and 22 together** (shared query). 3 enables 20 later. Land 30 early
   so later UI work (8, 12–15) has regression coverage.
4. **Items 9, 19, 20, 27 and 28** can be developed and tested behind the preview gate. Their
   public effect waits for an explicit owner decision about the gate.
5. **Item 6** starts only after the owner picks a provider and its official free-tier source
   has been verified.

Every item is meant to ship as its own small, reviewable change with tests. Nothing in this
roadmap approves deployment, production configuration changes, or changes to the preview
gate.
