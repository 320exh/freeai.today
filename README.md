# FreeAI.today

A tracker for which AI models are available for **free** — across direct provider APIs,
aggregators, cloud credits, local/hosted OSS, and coding
harnesses. It emphasizes **verified, fresh data** with transparent
rankings and a clear separation between demo/seed data and live-confirmed data.

## Stack

- **Next.js 16** (App Router) + **React 19** + **TypeScript**
- **Tailwind CSS v4**
- **`node:sqlite`** (Node 24+) as the single datastore — no separate DB server
- **Vitest** for unit/integration tests

> Requires Node.js 24 or newer. The minimum is declared in `package.json` and `.nvmrc`.

## Scripts

```bash
npm run dev        # start dev server (http://localhost:3000)
npm run build      # production build
npm run start      # serve the production build
npm run typecheck  # tsc --noEmit
npm run test       # vitest run (in-memory DB, seeded)
```

## Data & freshness model

The database is seeded from `src/lib/seed-data.ts` + `src/lib/seed-availability.ts` via
`seedDatabase()`. Seeded rows are marked `data_origin = 'seed'` so the UI shows them as
**demo data**, never as "live verified". Real data should be entered through the admin
verification workflow (`/admin`) or automated collectors (see `src/lib/collectors/` and
`COLLECTORS.md`). Three live collectors exist: **OpenRouter** (`free_through_aggregator`, an
aggregator), **Gemini / Google AI Studio** (`direct_api`), and **Groq** (`direct_api`, a direct
provider API free tier). A live collector writes
`data_origin = 'live_collector'` (automated, not admin/human-verified). Collectors normally set
`verification_confidence = 'likely'`; Groq can set confidence to `verified` when a live catalog
entry is corroborated by its official Free Plan table. That source confidence does not promote the
row to production or make it human-verified. Only an explicit admin verification sets
`data_origin = 'production'`.

Key concepts:

- **Freshness tiers** (`live_verified`, `likely`, `unverified`, `seed_demo`, `stale`,
  `expired`, `unavailable`) are computed from `data_origin`, `verification_confidence`, and
  `last_verified_at` — not stored redundantly. `live_verified` requires a recent, verified
  production row; a recent collector row remains `likely`, even when its source confidence is
  `verified`.
- **Verification history** is append-only: every verification writes a `verification_history`
  row and a `change_history` row, so nobody can silently rewrite the past.
- **Contradiction detection** (`detectContradictions`) flags quality problems: a provider
  claiming two conflicting free-access types for the same model, "completely_free" routes
  that require a payment method, expired-but-still-available promos, etc.

## Layout

```
src/lib/
  db.ts              # connection, schema, additive migrations, resetDb
  types.ts           # all shared types (incl. DataOrigin, FreshnessTier)
  seed-data.ts       # providers + models
  seed-availability.ts / seed.ts  # availability, sources, links, harness compat, changes
  queries.ts         # reads: filtering, ranking, freshness, queue, contradictions
  actions.ts         # server actions: verify / add / report (mutations)
  api.ts             # serialization for API routes
  format.ts          # labels, freshness/access maps, helpers
  collectors/        # future data-collector framework (see ARCHITECTURE.md)
src/app/
  page.tsx           # dashboard
  models/ providers/ harnesses/ best/ changes/ compare/ admin/
  api/               # JSON endpoints (see API.md)
```

## Documentation

- `DATABASE_DESIGN.md` — schema as implemented
- `ARCHITECTURE.md` — layering, data flow, and the collector roadmap
- `COLLECTORS.md` — **live collector contract, how to run them, what "free" means, and the
  checklist every new provider collector must satisfy**
- `API.md` — JSON API surface
- `DATA_VERIFICATION.md` — how freshness and verification work
- `CONTRIBUTING.md` — contribution workflow
- `SECURITY.md` — canonical preview-gate and authentication model

## Admin security (read this before deploying)

Authentication uses **HTTP Basic Auth** with a single admin identity. Before deploying, set
`ADMIN_PASSWORD_HASH`; `ADMIN_USERNAME` is optional and defaults to `admin`.

```bash
# Optional; defaults to admin.
ADMIN_USERNAME=admin
# Required scrypt hash.
ADMIN_PASSWORD_HASH=salt:derived_key_hex
```

Generate a password hash:

```bash
node -e "
const { scrypt, randomBytes } = require('crypto');
const { promisify } = require('util');
const scryptAsync = promisify(scrypt);
const salt = randomBytes(16).toString('hex');
const password = 'your-strong-password';
(async () => {
  const dk = await scryptAsync(password, salt, 64);
  console.log(salt + ':' + dk.toString('hex'));
})();
"
```

- See [SECURITY.md](SECURITY.md) for the current public access model and exact
  admin-protected surfaces. The optional preview gate is archived in
  [PRIVATE_PREVIEW_MODE.md](PRIVATE_PREVIEW_MODE.md).
- **Never deploy without HTTPS** — Basic Auth sends credentials on every request.
