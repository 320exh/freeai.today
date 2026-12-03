# Deployment — FreeAI.today

Verified deployment-readiness for the decided target: a **persistent Linux host** running
`next start` (Node ≥ 22.5, persistent SQLite, co-located scheduler). **No source or config
changes were required to deploy.** This document records the verified prerequisites and the
exact commands. Architecture decisions are closed — see `docs/HANDOFF.md` §14c.

## 1. Prerequisites (Linux host)

- **Node.js**: use **Node ≥ 24** (recommended) — `node:sqlite` is unflagged and stable there.
  Node 22.13+ / 23.4+ also work (unflagged, still experimental). **Avoid Node 22.5–22.12**,
  which require starting Node with `--experimental-sqlite` (would have to be threaded through
  `next start`). The app uses the built-in `node:sqlite`; there are no extra native
  dependencies.

  > **Production note:** the live deployment currently runs **Node v24.19.0** (the ≥ 24 line, so
  > `node:sqlite` is unflagged and stable). This satisfies the DEPLOY.md ≥ 24 recommendation. Do
  > not change the Node version as part of documentation/config work.
- **npm** (ships with Node). A `package-lock.json` is committed, so `npm ci` is reproducible.
- A **writable, persistent directory** for the database (default `data/` under the project
  root). Back this volume up — it is the only stateful store.
- (Recommended) a **reverse proxy** (Caddy/nginx) terminating TLS in front of `next start`.
- (Recommended) a **process manager** — a systemd service is the simplest — to keep the app
  alive and to host the scheduler timer.

## 2. Build & install

```bash
git clone https://github.com/320exh/freeai.today.git && cd freeai.today
npm ci
npm run build          # `next build` — safe on a clean host; it does NOT touch the DB.
```

The SQLite file and seed data are created automatically on the **first request**
(`queries.ts` → `ensureSeeded()`), so no manual seeding step is needed.

## 3. Environment variables

Create `.env.local` in the project root (it is gitignored).

**REQUIRED**
- `ADMIN_PASSWORD_HASH` — scrypt hash for the admin user. Generator is in `.env.example`.
  `/admin` throws if this is missing, so it must be set in production.

**OPTIONAL**
- `ADMIN_USERNAME` — default `admin`.
- `PREVIEW_PASSCODE` — **temporary private-preview setting**. While set, every public page path
  shows the same construction page with a preview button. The button opens HTTP Basic Auth
  (`preview` / this passcode), then returns to the requested page; the root returns to `/dashboard`.
  Public API endpoints also require this passcode. Admin routes retain their existing separate
  authentication. Set it in production `.env.local`. Remove the temporary gate from
  `src/middleware.ts` and this variable when the site is ready to be public again. In production,
  a missing passcode fails closed rather than exposing the preview.
- `SITE_URL` — public base URL for `sitemap.xml` / `robots.txt` (default
  `https://example.com`). In production this is set to `https://freeai.today`.
  The canonical hostname is the apex `freeai.today`; both `www.freeai.today` and
  `freemodelwatch.freeai.today` return a 301 redirect to `https://freeai.today/`.
- `GEMINI_API_KEY` — enables live Google Gemini discovery; without it the Gemini collector
  falls back to the bundled official snapshot.
- `FREEAI_DB_PATH` — absolute path to the SQLite file (default `<cwd>/data/freeai.db`). Keep
  the default unless you redirect the whole `data/` volume; the scheduler lock file lives
  next to it.

> `OPENROUTER_API_KEY` is listed in `.env.example` but is **not** read by the code
> (OpenRouter is fetched from its public API). It can be omitted.

## 4. Start (persistent web server)

Run from the project root so `data/` resolves to `<cwd>/data`:

```bash
npm run start            # next start (default port 3000)
# pin a port:  npm run start -- -p 3000
```

Put it behind the reverse proxy and manage it with systemd (see §7), not a bare foreground
shell.

## 5. Collector command (scheduler)

Runs OpenRouter + Gemini sequentially, failure-isolated; exits non-zero only if a collector
fails/crashes (a `partial` run is still exit 0). **Safe to invoke repeatedly** — upserts are
idempotent and `flock` serializes overlapping runs:

```bash
flock -n data/.collect.lock npm run collect:all
```

`collect:all` resolves the DB via the same cwd/`data` (or `FREEAI_DB_PATH`), so run it from
the project root with the same env as the web server.

> **Provision the persistent data directory before the scheduler runs.** The lock file is
> `data/.collect.lock`, and `flock` opens it **before** the collector initializes the database
> (which would otherwise create `data/`). On a completely fresh host the collector timer could
> fire before the web app has created `data/`, and `flock` would fail. Create it once,
> explicitly, owned by the app user:
>
> ```bash
> install -d -o <app-user> -g <app-user> -m 0755 /opt/freeai/data
> ```
>
> The systemd unit below also guards against this with an `ExecStartPre` `mkdir -p`.

## 6. Known limitation — cross-process route cache

`buildFreeAccessRoutes()` caches results in an in-memory module singleton **inside the running
`next start` process**. Server actions invalidate it in-process, but the scheduled collector
runs in a **separate process** (`tsx`), so after `collect:all` the web server's cache is stale
until it is invalidated. Pragmatic ops fix (no code change): restart the web service after each
collection, e.g. in the same timer unit:

```bash
flock -n data/.collect.lock npm run collect:all && systemctl restart freeai
```

Keep to a **single `next start` instance** — the cache is per-process.

## 7. Minimal systemd sketch (reference, not committed)

`/etc/systemd/system/freeai.service`
```ini
[Unit]
Description=FreeAI.today
After=network.target

[Service]
WorkingDirectory=/opt/freeai
EnvironmentFile=/opt/freeai/.env.local
ExecStart=/usr/bin/npm run start -- -p 3000
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/freeai-collect.service` (invoked by a matching `.timer`)
```ini
[Service]
WorkingDirectory=/opt/freeai
EnvironmentFile=/opt/freeai/.env.local
Type=oneshot
User=ubuntu
# Ensure the persistent data directory exists BEFORE flock opens the lock file,
# so a fresh-host timer tick can never fail on a missing data/ dir.
ExecStartPre=/usr/bin/mkdir -p /opt/freeai/data
# Overlap protection via flock. Collect, then refresh the web server's route cache
# by restarting it ONLY when collection succeeded (best-effort restart).
ExecStart=/usr/bin/flock -n /opt/freeai/data/.collect.lock /bin/bash -c 'cd /opt/freeai && /usr/bin/npm run collect:all; rc=$?; if [ $rc -eq 0 ]; then /usr/bin/sudo /usr/bin/systemctl restart freeai || true; fi; exit $rc'
```

**Restart semantics (matches the route-cache boundary in §6):** the `ExecStart` runs
`collect:all` under a `flock`, captures its exit code, and restarts `freeai` **only if** the
collect exited **0** (the restart is best-effort — `|| true` — so a restart failure never masks a
successful collect). So:
- a **successful/partial** collect (exit 0) → `freeai` is restarted, clearing the stale
  in-memory route cache;
- a **failed** collect (non-zero) or a **locked-out** `flock -n` (non-zero) → the unit is
  marked failed and **`freeai` is NOT restarted**.

This gives the exact documented behavior: refresh the web cache on success, do not churn it
on failure. The timer just needs the service name; a `.timer` unit like:

```ini
[Unit]
Description=FreeAI.today collector timer
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
```

Enable both the timer and the web service with `systemctl enable --now freeai.timer freeai`.

## 8. Post-deploy validation

Run the deployment smoke test against the live instance (from the project root on the host,
with the same env as the app — it never prints secret values):

```bash
npm run smoke:deploy -- --base-url http://localhost:3000
# fuller run (runs the collector + exercises web restart; supply the plaintext admin password to
# verify a successful login):
SMOKE_ADMIN_PASSWORD='<admin password>' npm run smoke:deploy -- --base-url https://<domain> --collector --restart
```

It reports PASS/FAIL/SKIP for: required/optional env config, public endpoint availability,
DB readability, unauthenticated admin rejection (401), admin auth with valid/invalid
credentials (when `SMOKE_ADMIN_PASSWORD` is set), the `collect:all` exit-code contract
(`--collector`), systemd unit/timer structure and activity (`--unit freeai`), and DB
persistence across a web restart (`--restart`). Non-destructive by default.

## 9. Production deployment (verified baseline)

This section records the **known-good production state** as the canonical reference. Treat it
as the baseline; do not change it as part of documentation/config work.

- **Host**: Oracle Cloud Ubuntu VM (Always Free, $0). Project path `/opt/freeai`.
- **Canonical URL**: `https://freeai.today/` (HTTP 200).
  - `https://www.freeai.today/` → 301 → `https://freeai.today/`
  - `https://freemodelwatch.freeai.today/` → 301 → `https://freeai.today/`
  - HTTP on all three hostnames → HTTPS redirect.
- **TLS**: **Cloudflare Origin CA** (cert `/etc/caddy/origin-ca/freeai.today.crt`, key
  `/etc/caddy/origin-ca/freeai.today.key`), valid. The Cloudflare proxy is set to SSL/TLS
  **Full (strict)**, so only the matching Origin CA cert is accepted. **Caddy**
  (`/etc/caddy/Caddyfile`) terminates TLS with this cert; the previous Let's Encrypt config is
  backed up at `/etc/caddy/Caddyfile.bak.le`. Do not revert to Let's Encrypt without also
  updating Cloudflare SSL/TLS mode.
- **App**: Next.js served on `127.0.0.1:3000`; fronted by Caddy. Managed by systemd
  service **`freeai`** (active). Collector timer: **`freeai.timer`** (runs `freeai-collect`).
- **Env**: `SITE_URL=https://freeai.today`.
- **UFW**: active, default-deny incoming. Inbound `80/tcp` and `443/tcp` are allowed **only
  from the Cloudflare IPv4 + IPv6 ranges**; `22/tcp` is allowed **only from admin IP
  `108.247.52.154`**. No unexpected pre-UFW iptables REJECT rules remain. Do not reset UFW.
- **Oracle**: resources remain Always Free / $0. Do not enable any paid resource. The OCI
  Security List (stateful; no NSG attached) permits inbound `80/tcp` and `443/tcp` **only from
  the Cloudflare IPv4 ranges**, and `22/tcp` **only from `108.247.52.154/32`**; `3000/tcp` is
  not exposed. Egress is all-allowed.
- **DNS**: authoritative/public DNS resolves `freeai.today` → `161.153.82.168` (Google DNS
  confirmed). Do **not** change production DNS — see maintenance item §10.4.

### 9.1 Network perimeter (verified lockdown)

Both network perimeters (OCI Security List and host UFW) were tightened so the origin is
reachable only through Cloudflare, and administrative SSH is restricted to the operator's
current public IP. Verified end-to-end on 2026-08-18.

| Layer             | Port            | Allowed from …                                  | Blocked from          |
|-------------------|-----------------|-------------------------------------------------|-----------------------|
| OCI Security List | 80/tcp, 443/tcp | Cloudflare IPv4 ranges only                     | everything else       |
| OCI Security List | 22/tcp          | `108.247.52.154/32` only                        | everything else       |
| OCI Security List | 3000/tcp        | not exposed                                     | everything            |
| UFW               | 80/tcp, 443/tcp | Cloudflare IPv4 + IPv6 ranges only              | everything else       |
| UFW               | 22/tcp          | `108.247.52.154` only                           | everything else       |

Consequences (verified):
- The public site works **only through Cloudflare** (`https://freeai.today/` → 200;
  `www`/`freemodelwatch` → 301). All three DNS records are proxied (orange-cloud) under
  Cloudflare SSL/TLS **Full (strict)**, and the origin presents the **Cloudflare Origin CA**
  certificate.
- **Direct access to the origin** (`161.153.82.168:80` / `:443` from a non-Cloudflare IP) is
  blocked at both perimeters.
- OCI has no IPv6 Cloudflare rule because the VNIC has no global IPv6 address; Cloudflare
  reaches the origin over IPv4. The UFW IPv6 Cloudflare rules are therefore defensive only.

### 9.2 Operational caveat — admin SSH is IP-restricted

SSH (port 22) is intentionally locked to the operator's **current public IP
`108.247.52.154`** at both the OCI Security List and UFW. If that public IP changes (e.g., the
operator's ISP reassigns it, or the connection is made from a different network), **SSH — and
therefore all administrative access — will be refused** until the allow-lists are updated.

To recover or change the allowed IP:
- **OCI**: edit the Security List ingress rule `22/tcp` → `108.247.52.154/32` (console only;
  cannot be changed over SSH).
- **UFW**: `sudo ufw allow from <new-ip> to any port 22`, then remove the old rule
  (`sudo ufw delete allow from 108.247.52.154 to any port 22`, or by number via
  `sudo ufw status numbered`).
- **Out-of-band fallback**: if locked out, use the OCI **Instance Console Connection**
  (VNC/serial) to regain shell access and repair the rules.

### 9.3 Security contact & inbound email (`security@freeai.today`)

`security@freeai.today` is a **functional inbound email address** used as the project's
published security contact. Cloudflare Email Routing receives the mail and forwards it to a
verified external destination; the Oracle server does **not** run a mail server.

**Public security contact (`security.txt`).** The live site serves
`https://freeai.today/.well-known/security.txt` (verified HTTP 200) containing:

```text
Contact: mailto:security@freeai.today
```

This file is served directly by **Caddy on the Oracle Cloud server**, **outside the Git
repository** — it is not version-controlled with the application. A repository-only audit will
therefore not reveal where the security contact address is defined.

**Inbound flow.** `security@freeai.today` → Cloudflare Email Routing → verified external
destination. Cloudflare Email Routing is enabled and active (`status: ready`); the routing rule
forwards `security@freeai.today` to a verified external destination. The destination is
intentionally **not documented here** for privacy.

**Verification.** The path was tested end-to-end: an email sent to `security@freeai.today`
arrived at the destination inbox (initially classified as spam by Gmail, then marked "Not spam"
and received successfully).

**Email authentication (auto-configured by Cloudflare Email Routing — do not hand-edit):**

- **MX**: three records `freeai.today` → `route1.mx.cloudflare.net`, `route2.mx.cloudflare.net`,
  `route3.mx.cloudflare.net` (Cloudflare-managed).
- **SPF**: `v=spf1 include:_spf.mx.cloudflare.net ~all`. (The record was originally
  `v=spf1 -all`; Cloudflare Email Routing changed it automatically when routing was enabled. Do
  not treat the old `-all` value as current.)
- **DKIM**: Cloudflare-managed record at `cf2024-1._domainkey.freeai.today`.
- **DMARC**: `v=DMARC1; p=reject; adkim=s; aspf=s; pct=100` (unchanged).

**Scope.** This is **inbound email forwarding only**. Outbound email sending from `@freeai.today`
is **not** configured.

**Admin address.** `admin@freeai.today` is **not** currently configured — do not assume it exists
or is functional. It may be added later if needed.

**External configuration note.** The Cloudflare Email Routing setup (routing rule, destination
address, and the MX/SPF/DKIM records above) lives in Cloudflare, **outside the Git repository**. A
repository-only audit will not reveal the `security@freeai.today` forwarding rule. Manage it via
the Cloudflare dashboard or `scripts/cloudflare.ps1` (§11).

## 10. Maintenance backlog (non-blocking)

Tracked future tasks. None block the current healthy deployment; do not fix as part of
documentation/config work.

1. **Node upgrade.** RESOLVED — production now runs **Node v24.19.0**, satisfying the DEPLOY.md
   ≥ 24 recommendation (verified `node:sqlite` + `next build`). No further upgrade pending.
2. **Caddyfile formatting.** Run `caddy fmt` on `/etc/caddy/Caddyfile` to normalize formatting.
   Cosmetic; no behavioral change intended.
3. **`Server Reference ID did not match` errors.** Monitor for recurrence of the transient
   Next.js errors after future restarts/deployments; investigate only if they persist.
4. **ISP resolver NODATA.** The user's local ISP resolver currently returns NODATA for
   `freeai.today`, while Google DNS (`8.8.8.8`) resolves it correctly to `161.153.82.168`. This
   is a **local resolver issue, not a production DNS failure** — authoritative/public DNS is
   working. Do not change production DNS or Cloudflare to "fix" the local resolver.
5. **Admin auth hardening (from the 2026-08-22 security audit, see §13).** Failed Basic Auth
   attempts on `/admin`, `/admin/*`, `/api/admin/*`, and `/api/verification-queue` are currently
   **unlimited and unlogged** (middleware deliberately does not rate-limit admin paths; the
   endpoint handlers perform no throttling). Add rate limiting / lockout for these surfaces as a
   separate change.
6. **Caddy access logging (from the 2026-08-22 audit).** Caddy currently keeps no access logs
   (`/var/log/caddy` is empty; no `log` directive in the Caddyfile), so there is no request-level
   forensic trail — during the 2026-08-22 review, Cloudflare zone analytics were the only source
   of request telemetry. Enable access logging (journald is sufficient) as a separate change.
7. **Optional credential hygiene (deferred by owner decision).** Rotate `ADMIN_PASSWORD_HASH`
   and/or rename the `Basic realm="FreeAI.today Admin"` challenge. The 2026-08-22 audit found no
   evidence of compromise, so the owner explicitly declined rotation during remediation.

## 11. Cloudflare API access (local credentials)

Cloudflare API operations for `freeai.today` are performed from the local machine with a small
PowerShell helper, so tokens never enter source, commits, or chat.

- **Credentials are stored in `.env.local`** at the project root (gitignored — see §3). It holds
  exactly two variables and **must NEVER be committed**:
  - `CF_READ_TOKEN` — for **read-only** Cloudflare API operations.
  - `CF_WRITE_TOKEN` — for Cloudflare **configuration changes** (mutations).
- **Helper:** `scripts/cloudflare.ps1`. It loads `CF_READ_TOKEN` / `CF_WRITE_TOKEN` from
  `.env.local` (session-scoped, nothing written to disk) and exposes:
  - `CF` — read-only calls (`CF_READ_TOKEN`).
  - `CFw` — mutating calls (`CF_WRITE_TOKEN`).
- **OpenCode / Hy3 sessions:** OpenCode launches PowerShell with `-NoProfile`, so the profile
  dot-source is not loaded. When Cloudflare access is needed, dot-source the helper explicitly
  from the project root:
  ```powershell
  . scripts/cloudflare.ps1
  ```
- **Rules:** never paste Cloudflare token values into source code, documentation, commits, or
  chat; never commit `.env.local`.
- **Lost credentials?** Inspect the persistent `.env.local` setup (and the profile dot-source)
   **before** creating new tokens. No token values are kept in this repository.

## 12. Git-based deployment & CI

The repository on GitHub (`main`) is the **source of truth**. Production is a
Git-tracked checkout of `origin/main` at `/opt/freeai` — it is **not** updated with
`scp`.

### 12.1 Development

```text
edit
→ npm test            # verified vitest suite; no secrets required
→ git commit
→ git push origin main
```

Every push to `main` (and every PR against `main`) triggers GitHub Actions CI
(`.github/workflows/ci.yml`), which installs dependencies with `npm ci` and runs
`npm test`. A red run means the suite failed — fix locally and re-push. CI needs no
production secrets; the test suite mocks external services.

### 12.2 Production update (Git pull, not scp)

The server's working tree tracks `origin/main`. Deploy a new commit with:

```bash
cd /opt/freeai
git fetch origin
git reset --hard origin/main
```

`reset --hard` rewrites only tracked files. These **server-only** resources are left
untouched (Git does not manage them):

- `.env.local` — server-only secrets (never committed, never in CI)
- `data/freeai.db` — the server-local SQLite database
- `freeai.timer` / `freeai-collect.service` — server-local scheduler units
- Caddy (`/etc/caddy/Caddyfile`) and Cloudflare — server-side, outside the repo

#### When is a rebuild/restart required?

Only for **application source changes**:

```bash
npm run build
sudo systemctl restart freeai
```

Documentation-only or CI-infrastructure commits (e.g. `DEPLOY.md`, `.github/`) do
**not** require a rebuild or restart — the running app is unaffected.

### 12.3 Scheduler (verified)

- **`freeai.timer`** — `OnCalendar=hourly`, `Persistent=true` (catches up a missed
  tick after downtime). Enabled and active.
- **`freeai-collect.service`** — `Type=oneshot`, runs `npm run collect:all`
  (OpenRouter + Gemini + Groq, failure-isolated, idempotent upserts). See §5–§7 for
  the full unit definitions.
- **`flock` overlap protection** — `flock -n /opt/freeai/data/.collect.lock` so two
  ticks can never run concurrently.
- After a **successful** collect (exit 0), the unit's `ExecStartPost` runs
  `systemctl restart freeai`, clearing the web process's in-memory route cache (§6).
  A failed or locked-out run does **not** restart the web service.
- **Inspect status / logs:**
  ```bash
  systemctl status freeai.timer freeai-collect.service freeai
  systemctl list-timers freeai.timer
  journalctl -u freeai-collect.service -u freeai --since "2 hours ago"
  ```

### 12.4 Post-deploy smoke test

`scripts/deploy-smoke.ts` (run via `npm run smoke:deploy`) is a safe, read-only
verification of a deployed instance. It checks env config, public-endpoint HTTP
status (`/`, `/api/models/free`, `/models`, `/api/providers`), `/admin` → 401,
DB readability, **live-provider coverage** (`/api/models/free` must include
`openrouter`, `google`, and `groq`), and systemd unit/timer structure. It never
prints secrets and is non-destructive by default.

Run it from the server (local-origin, behind Caddy) with the app's env loaded:

```bash
cd /opt/freeai
set -a && . .env.local && set +a
npm run smoke:deploy -- --base-url http://localhost:3000
```

Opt-in, state-changing checks (not needed for a routine health check):
- `--collector` — also run `npm run collect:all` and verify its exit-code contract
- `--restart` — exercise a web restart and confirm DB persistence
- `--admin-password '<pw>'` — verify a successful admin login (200) and a rejected
  bad login (401)

Exit code is `0` only if no check FAILED.

## 13. Incident record — unexpected public authentication prompt (2026-08-22)

This section records the completed remediation of the unexpected native browser
"Sign in" prompt on the public site, and the security audit that preceded it.
Status: **closed** (owner-verified admin login after deploy). Follow-up hardening
items live in §10 (items 5–7); do not re-litigate them here.

### 13.1 Symptom and root cause

Visiting `https://freeai.today` made the browser show its **native HTTP Basic
sign-in dialog** before the page could be used. Cause chain, all verified:

1. The site-wide navigation (`src/components/Nav.tsx`) contained an
   `{ href: "/admin", label: "Admin" }` link, rendered on every page since the
   initial commit (2026-08-16). The homepage additionally linked to `/admin`
   from a stat card and several alert cards.
2. Next.js App Router **prefetches** `<Link>` targets in the viewport. The
   prefetch request to `/admin` hit the middleware and received
   `401` + `WWW-Authenticate: Basic realm="FreeAI.today Admin"`
   (`src/middleware.ts` → `src/lib/auth.ts`).
3. A same-origin fetch that receives a Basic challenge makes the browser pop
   the native dialog — so the prompt appeared on public pages without any user
   interaction. Caddy and Cloudflare were ruled out (Caddyfile has no auth
   directives; zone has zero Access apps).

**Next.js 16 gotcha (important for future changes):** Next.js strips its
internal router headers (`rsc`, `next-router-prefetch`, …) from incoming
requests **before middleware runs**, so middleware cannot detect prefetch state
via those headers. The working discriminator is **`Sec-Fetch-Mode`**: browser
fetches/prefetches send `cors`/`empty`; document navigations send `navigate`;
non-browser clients send nothing.

### 13.2 Security audit verdict (read-only, 2026-08-22)

- `/admin` was **properly protected** throughout: unauthenticated requests got
  `401 {"error":"Unauthorized"}` only; the admin page never rendered. All
  mutating server actions and admin API endpoints enforce Basic Auth (+
  same-origin CSRF checks on the collect endpoints). No bypass exists.
- **No evidence of unauthorized access.** Cloudflare edge analytics (Aug 18–22)
  show routine mass-scanner noise (`/admin/.env`, `/adminfuns.php`, `phpinfo`
  probes, …) — all rejected (401/404/301/308). `/admin` never returned 200 to
  anyone; no POST ever succeeded on an admin endpoint; the SQLite DB contains
  zero admin-attributed rows since launch.
- Two authenticated **read-only** `GET`s to `/api/admin/collect/*` on
  2026-08-20 ~04:00 UTC (last-20-runs metadata; no mutation, no secrets) were
  attributed to operator activity (US origin, midnight local time, followed by
  a groq CLI run that requires shell access locked to the operator IP, and
  same-day collector-UI development artifacts). Residual uncertainty is noted
  only because no request-level logs existed (see §10 item 6).
- Exposure window of the *challenge* (not any data): since production launch
  (~2026-08-17/18) until remediation (~5 days).

### 13.3 Remediation (deployed at `5c4dce2`)

- `src/components/Nav.tsx` — removed the `/admin` entry from the public nav.
- `src/middleware.ts` + `src/lib/auth.ts` — on unauthenticated `/admin*`
  requests, `WWW-Authenticate` is suppressed **only for fetch-style requests**
  (`sec-fetch-mode` present and ≠ `navigate`); document navigations and
  non-browser clients (curl, smoke tests) still receive the full challenge.
  Authentication logic itself is unchanged and remains fully enforced.
- Intermediate commit `288f4ec` (header-based prefetch detection) was superseded
  by `5c4dce2` after live verification exposed the Next.js header-stripping
  behavior above.
- Tests: 337 passed (incl. 3 new regression tests). `next build` clean locally
  and on the server. Server smoke test: 15 PASS / 0 FAIL. Owner manually
  verified admin login with real credentials post-deploy.
- Residual note: the homepage stat/alert cards still link to `/admin`; clicking
  them is an in-app fetch navigation and now gets a silent 401 instead of a
  prompt. Admin access should use a bookmarked `https://freeai.today/admin`
  (direct navigation → normal prompt → login works).
