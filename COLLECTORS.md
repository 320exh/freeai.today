# Live Collectors

This document is the contract for FreeAI.today's automated data collectors. The **OpenRouter
collector** (`src/lib/collectors/openrouter.ts`) is the first live collector and is the
**reference template** for every provider that follows. Three further live collectors —
**Gemini / Google AI Studio** (`gemini.ts`), **Groq** (`groq.ts`), and **SambaNova Cloud**
(`sambanova.ts`) — follow the same contract and are documented below.

> Other providers in the app (OpenAI, Anthropic, Google, etc.) may still contain **seed/demo
> data** only. Seed data is curated for the UI but is explicitly *not* live-verified.

## How to run the OpenRouter collector

```bash
# LIVE — writes to the database (data_origin = 'live_collector')
npm run collect:openrouter

# DRY RUN — fetches + normalizes, reports what would change, writes nothing
npm run collect:openrouter:dry

# Or programmatically
import { runOpenRouterCollector } from "@/lib/collectors/run";
await runOpenRouterCollector({ dryRun: false });
```

You can also run it from the admin UI (`/admin` → "Live Collectors") which shows a
loading/success/failure banner and the run history.

## How to run the Gemini / Google AI Studio collector

```bash
# LIVE — writes to the database (data_origin = 'live_collector')
npm run collect:gemini

# DRY RUN — fetches + normalizes, reports what would change, writes nothing
npm run collect:gemini:dry

# Or programmatically
import { runGeminiCollector } from "@/lib/collectors/run";
await runGeminiCollector({ dryRun: false });

# Optional: live discovery against the real model list (requires a key)
GEMINI_API_KEY=xxx npm run collect:gemini
```

The Gemini collector is the **second** live collector. It is deliberately modeled on the
OpenRouter collector but proves a *different* product claim: Google offers a **direct provider
API free tier** (`access_type = direct_api`), whereas OpenRouter offers **free inference through
an aggregator** (`access_type = free_through_aggregator`). The two are never collapsed into one
generic "free" representation — see `src/lib/format.ts` (`ACCESS_LABELS` / `ACCESS_WHY`) and
`src/components/ui.tsx` where `DIRECT` and `AGG` badges are visually distinct.

> Without `GEMINI_API_KEY`, the collector falls back to a clearly-labeled, frozen snapshot of the
> official model catalog (`GEMINI_CATALOG_SNAPSHOT`) so it is runnable anywhere. Set the key for
> true live discovery (the `models.list` endpoint requires it).

### How Gemini "free" is classified

A model is free when Google's official pricing page lists it as **"Free of charge"** for input
and output. The authoritative free-tier set is transcribed into `GEMINI_FREE_TIER`
(`src/lib/collectors/gemini.ts`), sourced from `https://ai.google.dev/gemini-api/docs/pricing`.

### Gemini limits: what we capture vs. what we DON'T invent

Google's official rate-limits docs **do not publish a fixed public RPM/RPD/TPM grid** for the
standard Gemini API — the docs state limits vary by usage tier and are shown per-project in AI
Studio. Therefore:

- `rate_limit_rpm` → **null** (unknown / dynamic per tier — never invented)
- `daily_limit` → **null** (unknown / dynamic per tier — never invented)
- `rate_limit_tpm` → the **published per-model token-rate limit** from the official rate-limits
  page (captured where Google publishes one), clearly noted as the only token-rate figure Google
  exposes.
- `context_window` / `max_output_tokens` → captured from the live `models.list` API (real,
  per-model limits).

Free routes are stored with `requires_payment_method = 0` (Free tier needs no credit card) and
`requires_api_key = 1` / `requires_signup = 1`.

### Gemini sources

Each imported route links to **four** official sources (not one), because the claim spans
multiple official pages:

- `src-gemini-models-api` — model catalog (`models.list` / models doc)
- `src-gemini-pricing` — pricing ("Free of charge" tier)
- `src-gemini-rate-limits` — published per-model token-rate limits
- `src-gemini-billing` — Free tier requires no card

This matches the app's "one claim, multiple evidence sources" model (see DATA_VERIFICATION.md).

## How to run the Groq collector

```bash
# LIVE — writes to the database (data_origin = 'live_collector')
npm run collect:groq

# DRY RUN — fetches + normalizes, reports what would change, writes nothing
npm run collect:groq:dry

# Or programmatically
import { runGroqCollector } from "@/lib/collectors/run";
await runGroqCollector({ dryRun: false });

# Optional: live discovery against the real model list (requires a key)
GROQ_API_KEY=xxx npm run collect:groq
```

The Groq collector is the **third** live collector. Like Gemini, it proves a **direct provider
API free tier** (`access_type = direct_api`) — a distinct product from both the aggregator
(OpenRouter) and Google's Gemini API. It is the first collector to use a **hybrid source
strategy**: it correlates Groq's live model catalog with Groq's official Free Plan rate-limits
documentation to decide which models are free, rather than trusting a single source.

> Without `GROQ_API_KEY`, the collector falls back to a clearly-labeled, frozen snapshot of
> Groq's free-tier catalog (`GROQ_FREE_TIER`) so it is runnable anywhere. Set the key for true
> live discovery (`GET https://api.groq.com/openai/v1/models` requires it).

### How Groq "free" is classified

Groq exposes **no pricing API** — its free tier is defined by the official **Free Plan**
rate-limits page (`https://console.groq.com/docs/rate-limits`). The collector therefore
cross-checks two authoritative, independent sources:

1. **Live catalog** (`GET https://api.groq.com/openai/v1/models`, `GROQ_API_KEY` required) —
   authoritative for *which models exist* and their `active` flag, context window, and created
   date. It carries **no** pricing or free-tier information.
2. **Free Plan doc** (`https://console.groq.com/docs/rate-limits`, scraped) — authoritative for
   *which models are free* and their per-model free-tier RPM/TPM/RPD limits.

A model is classified **free** only when it is **active in the live catalog AND listed in the
Free Plan doc**. Anything only in the catalog (no free-tier evidence) is left **unknown** — the
collector never asserts it is free. Anything only in the doc but absent/inactive in the catalog is
treated as stale/removed and is **not emitted**. This is the inverse of OpenRouter's
"all usage dimensions == 0" rule: Groq's rule is "explicitly listed as free by the provider,
confirmed live."

### Groq limits: what we capture vs. what we DON'T invent

Groq's Free Plan doc publishes a **per-model free-tier rate grid** (RPM / TPM / RPD). The
collector captures these where the doc lists them:

- `rate_limit_rpm` → Free Plan RPM (captured from the doc)
- `rate_limit_tpm` → Free Plan TPM (captured from the doc)
- `daily_limit` → Free Plan RPD (captured from the doc)
- `context_window` → captured from the live `models` API (real, per-model limit)
- `max_output_tokens` → **null** (Groq does not publish a fixed public output-token cap)

Free routes are stored with `requires_payment_method = 0` (Free tier needs no credit card) and
`requires_api_key = 1` / `requires_signup = 1`.

### Groq sources

Each imported route links to **two** official sources, because the free claim spans two pages:

- `src-groq-models` — model catalog (`GET /v1/models`)
- `src-groq-rate-limits` — Free Plan rate-limits / free-tier definition

This matches the app's "one claim, multiple evidence sources" model (see DATA_VERIFICATION.md).

## How to run the SambaNova Cloud collector

```bash
# LIVE — writes to the database (data_origin = 'live_collector')
npm run collect:sambanova

# DRY RUN — fetches + normalizes, reports what would change, writes nothing
npm run collect:sambanova:dry
```

For live discovery, set `SAMBANOVA_API_KEY` in server environment configuration (or local
`.env.local`). The key must belong to a SambaCloud **Free Tier account with no payment method
linked**. SambaNova's authenticated `GET https://api.sambanova.ai/v1/models` catalog is
account/environment-scoped and does not identify the account tier; the collector cannot verify
that prerequisite. Never put a key in source control. Without a key, the collector uses a
clearly labeled, frozen snapshot of the official source and does not call SambaNova.

### How SambaNova free access is classified

The collector intersects two official sources:

1. The authenticated `/v1/models` response supplies current model IDs and any returned context
   and output-token limits.
2. SambaNova's [Free Tier rate-limits documentation](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
   supplies positive free-tier evidence and per-model quotas.

Only models present in both sources are emitted as free. A model's name or presence in the model
catalog alone is never enough. A model no longer listed in the Free Tier table is deactivated as
unavailable, not classified as paid. A live fetch or parse failure records a failed run and
leaves existing model/availability rows untouched.

The current Free Tier documentation lists:

- `gpt-oss-120b` — 20 RPM, 20 requests/day, 200,000 tokens/day
- `gemma-4-31B-it` — 20 RPM, 20 requests/day, 200,000 tokens/day

The 200,000 TPD quota is stored as `free_quota_value = 200000`, unit `tokens`, period `day`;
it is **not** misrepresented as TPM. RPM maps to `rate_limit_rpm`, and RPD maps to
`daily_limit`. The docs do not establish per-token prices, so input/output prices remain null;
the collector records Free Tier access, not a zero-priced inference claim.

SambaNova labels all SambaCloud models Preview/evaluation-only, not for production, and subject
to removal at short notice. Provider and model pages surface that restriction. Both official
model documentation and the API catalog are retained as provenance alongside the Free Tier
limits source. The model page is a shared official catalog rather than a dedicated per-model URL.

## How often should it run?

OpenRouter's free catalog changes frequently (models added, promoted, or removed). A reasonable
cadence is **hourly** via cron, with the dry-run available for CI/smoke checks. The collector is
idempotent: re-running against an unchanged catalog performs **zero** writes and creates **no**
duplicates or spurious history.

## What "free" means in FreeAI.today

A model is classified **free** only when **every** usage-priced dimension OpenRouter exposes is
explicitly `0` (zero cost):

- `prompt`, `completion`, `request`, `image`, `web_search`, `internal_reasoning`

Rules (see `classifyPricing` in `openrouter.ts`):

- A **missing** dimension is treated as free (assumed zero).
- A **positive** number on any dimension ⇒ **paid** ⇒ not imported.
- A **negative** price (OpenRouter uses `"-1"` as a sentinel for routing/meta models like
  `openrouter/auto` whose price is *not* a fixed per-token amount) ⇒ **cannot be asserted free**
  ⇒ **not imported**. This protects against false positives.
- The model name (e.g. a `:free` suffix) is **never** trusted on its own.

### Free does NOT mean unlimited

OpenRouter's catalog does **not** publish reliable per-model rate limits, request caps, or token
quotas. The collector therefore records, for every free route:

> Free inference pricing; usage limits (rate / request / token caps) are **not specified by the
> source**.

The model detail page surfaces this explicitly so users never read "free" as "unrestricted".

> **Gemini exception:** Google *does* publish a per-model token-rate limit (TPM). The Gemini
> collector captures it as `rate_limit_tpm` and links the rate-limits source. The per-minute
> request (RPM) and daily request (RPD) limits remain dynamic per usage tier and are stored as
> `null` (unknown), never invented.

> **Groq exception:** Groq publishes no per-token *pricing*; its Free Plan doc instead defines a
> per-model free-tier rate grid (RPM/TPM/RPD). The Groq collector classifies a model free only when
> it is **active in the live catalog AND listed in the Free Plan doc** (a positive-evidence rule),
> and captures the published free-tier RPM/TPM/RPD. This is the inverse of OpenRouter's
> all-dimensions-zero rule.

## What the collector CAN and CANNOT determine

| Can determine (from the API)            | Cannot determine (must not invent)        |
| --------------------------------------- | ----------------------------------------- |
| Model id, name, context window          | Rate limits / request caps / token quotas |
| Input & output modalities (incl. vision)| Uptime / SLA                              |
| Pricing (zero vs paid vs -1 sentinel)   | "Unlimited" usage                         |
| Reasoning / tool-calling support        | Whether a free tier will persist          |
| Per-model official page (source URL)    | Business intent of the provider           |

## Source accuracy

Every free route links to its **model-specific** OpenRouter page
(`https://openrouter.ai/models/{slug}`) as the primary evidence — clicking it lands on the exact
claim. A single authoritative `sources` row (`src-openrouter-models-api`) is attached as the
canonical catalog provenance; this is deliberate (one row, not 400 near-identical ones). The
model-specific `source_url` is what the UI surfaces first.

## The standard interface every future collector must satisfy

Copy this checklist when adding a provider. The OpenRouter collector is the reference
implementation.

### 1. Official source
- One documented, stable endpoint/URL that is the authoritative source for pricing/availability.
- If the provider has no public, stable source, **do not** build a collector.

### 2. Discovery
- Determine the full set of model ids the upstream exposes (OpenRouter returns them all in one
  call; other providers may need paging).

### 3. Normalization
- Map raw fields into `NormalizedModel` / `NormalizedAvailabilityRow` with **stable internal ids**
  (`{provider}__{externalId}`).
- **Vision** = input modalities that include `image` (multimodal understanding), *not* output
  modalities (image generation).
- Never trust model names for free/paid classification.

### 4. Free classification
- Define an explicit, documented rule for "free" (OpenRouter: all usage dimensions == 0).
- Handle sentinel/unknown values (e.g. `-1`) as **not free**, never as free.
- Distinguish `zero_cost_inference` from `paid` / `unknown`.
- Record *why* a model is free (the `free.reason` string powers the "Why is this free?" UI).

### 5. Provenance
- Write `data_origin = 'live_collector'` and `verification_confidence = 'likely'`.
- **Never** auto-promote to `production` / `verified` — only an admin verification does that.
- Link a model-specific source URL as primary evidence.

### 6. Idempotency
- Re-running against an unchanged catalog produces **zero** writes and **zero** duplicate rows.
- Reordering the upstream list must not create changes.

### 7. Change detection
- Paid → free: create availability + `change_history` (old → new values).
- Free → paid / disappeared: mark `is_active = 0`, `status = 'unavailable'` (**not deleted**),
  preserve `change_history` and `verification_history`.
- Field change (e.g. context length): update current value, preserve history.

### 8. Removal detection
- A free route absent from a subsequent catalog is marked removed/inactive, never deleted.

### 9. Failure safety
- The network fetch happens **first**; if it fails, **no** model/availability/source row is
  touched.
- Malformed JSON, HTTP errors, timeouts, empty/partial responses, and incomplete model objects
  must leave existing data intact and be reported as `failed` (with a warning where relevant).
- **Partial/truncated responses**: guard against mass-removal. If a run returns far fewer models
  than the previous successful run (e.g. `< 50%` when a previous run discovered `> 20`), refuse to
  mutate existing data and report the suspicious response.

### 10. Dry run
- Support a dry-run mode that reports would-be changes without writing.

### 11. Tests
- Unit tests for classification (incl. sentinel/negative prices) and normalization (vision, etc.).
- Integration tests for all five change-detection scenarios (A–E) using deterministic fixtures.
- Failure-safety tests proving existing data is untouched across timeout/HTTP/malformed/empty/
  incomplete/unexpected-format inputs.
- Idempotency + reordering tests.

### 12. Collector run history
- Every run (success/partial/failed, dry/live) records a `collector_runs` row with discovered /
  free / added / changed / removed counts, errors, and warnings, so the admin UI can audit it.

## Template (skeleton)

```ts
// src/lib/collectors/<provider>.ts
export const <PROVIDER>_PROVIDER_ID = "<provider>";
export const <PROVIDER>_SOURCE_ID = "src-<provider>-models";
export const <PROVIDER>_SOURCE_URL = "https://..."; // authoritative catalog

export function classifyPricing(p: Pricing | null): FreeClassification { /* explicit rule */ }
export function normalizeModel(raw: Raw): NormalizedModel { /* stable ids, vision=input, provenance */ }
export class <Provider>Collector {
  async fetchCatalog(opts): Promise<Raw[]> { /* fetch + retry/timeout */ }
}
```

Then wire it into `runOpenRouterCollector`-style orchestration (a `run<Provider>Collector`
function) and register it for the admin UI. Keep all DB writes inside `DbCollectorSink` so the
collector itself remains trivially testable and side-effect-free.
