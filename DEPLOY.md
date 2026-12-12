# Deployment — FreeAI.today

Verified deployment-readiness for the decided target: a **persistent Linux host** running
`next start` (Node ≥ 22.5, persistent SQLite, co-located scheduler). **No source or config
changes were required to deploy.** This document records the verified prerequisites and the
exact commands. Architecture decisions are closed — see `docs/HANDOFF.md` §14c.

## 1. Prerequisites (Linux host)

- **Node.js**: use **Node ≥ 24**, the minimum declared by `package.json` and `.nvmrc`.
  `node:sqlite` is unflagged and stable there. The app uses the built-in `node:sqlite`; there
  are no extra native dependencies.

  > **Production note:** the live deployment currently runs **Node v24.19.0**, which satisfies
  > the declared minimum. Do not change the deployed Node version as part of this repository
  > change.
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
See [SECURITY.md](SECURITY.md) for the canonical public-access and protected-route model.

**REQUIRED**
- `ADMIN_PASSWORD_HASH` — scrypt hash for the admin user. Generator is in `.env.example`.
  It must be set in production for admin authentication to work.

**OPTIONAL**
- `FREEAI_AGENT_AUTH_ENABLED` — must be exactly `true` to authorize a broker bearer token; keep
  it `false` on deployments where broker access has not been approved.
- `FREEAI_AGENT_AUTH_MODE` — `broker-rs256` selects the local public-key verifier. Other modes
  fail closed for broker bearer credentials in this release.
- `FREEAI_AGENT_SIGNING_ISSUER`, `FREEAI_AGENT_SIGNING_AUDIENCE`,
  `FREEAI_AGENT_SIGNING_SUBJECT`, `FREEAI_AGENT_SIGNING_PUBLIC_KEYS_JSON`, and
  `FREEAI_AGENT_SIGNING_REVOKED_KIDS` — broker-RS256 public verification configuration. Never
  put the signing private key or bearer tokens in this app's environment.
- `ADMIN_USERNAME` — default `admin`.
- `PREVIEW_PASSCODE` — retained only for the archived private-preview mode. Current request
  handling ignores it; setting it does not restrict the public site. See
  [`PRIVATE_PREVIEW_MODE.md`](PRIVATE_PREVIEW_MODE.md) for the approved reactivation procedure.
- `SITE_URL` — public base URL for `sitemap.xml` / `robots.txt` (default
  `https://example.com`). In production this is set to `https://freeai.today`.
  The canonical hostname is the apex `freeai.today`; both `www.freeai.today` and
  `freemodelwatch.freeai.today` return a 301 redirect to `https://freeai.today/`.
- `GEMINI_API_KEY` — required for live Google Gemini collection writes. Without it, the
  bundled official snapshot is available for read-only dry runs; normal collection fails
  without changing route data.
- `GROQ_API_KEY` and `SAMBANOVA_API_KEY` — required for live discovery by their respective
  collectors. Bundled snapshots are dry-run-only and are never persisted as current routes.
- `FREEAI_DB_PATH` — absolute path to the SQLite file (default `<cwd>/data/freeai.db`). Keep
  the default unless you redirect the whole `data/` volume; the scheduler lock file lives
  next to it.

### 3.1 Disabled broker-auth example (for deployments without approval)

This sample is for a deployment that intentionally keeps broker bearer authentication disabled.
It does not grant agent access and leaves owner Basic Auth unchanged. Use it only where broker
access has not been approved; its `false` setting is not the smoke expectation for an approved,
broker-enabled deployment. The JWK is public material and contains no private key:

```dotenv
FREEAI_AGENT_AUTH_ENABLED=false
FREEAI_AGENT_AUTH_MODE=broker-rs256
FREEAI_AGENT_SIGNING_ISSUER=https://freeai.today/agent-broker
FREEAI_AGENT_SIGNING_AUDIENCE=https://api.freeai.today
FREEAI_AGENT_SIGNING_SUBJECT=opencode
FREEAI_AGENT_SIGNING_PUBLIC_KEYS_JSON='{"opencode-640b0bfb49714ef48043a008424ea925":{"kty":"RSA","n":"p0bQguScRbD2aMCIA1plol2wADCDekmUnsYl_zYnfd8p17GM3N1ubKMgJyAx_tMxnfqEGGjcXIMNjg2S4LaDnyl9zNj32iAEyLbFDell33md4FX48lh2RUamr5CJV_ecwyzpiC-jCyg6GIrSwySx7Z8PW_nJUHDdpnNFa7uEp9wRetIk5fi4wPtYZXUQEiTEiwumotCklZvuF2CYYcYWqoWC8p4nt20FxHZr-WYR6fMh-tgSkYiNjOUAkraQiCUAEiPXoP14rcRWomt8Z6m22WomvbllCzPP5_669A3s69A7nZIUnfpLNvsCuTST1E2LEhx_Uoq3VwibDcnUURo5jQ","e":"AQAB","alg":"RS256","kid":"opencode-640b0bfb49714ef48043a008424ea925","use":"sig","key_ops":["verify"]}}'
FREEAI_AGENT_SIGNING_REVOKED_KIDS=
```

The key ID is `opencode-640b0bfb49714ef48043a008424ea925`. This disabled-auth example does not
change production settings. When validating a deployment that intentionally uses it, pass
`--expect-agent-auth disabled`; approved broker-enabled production uses the enabled expectation
and `broker-rs256` mode shown below.

The application enables SQLite WAL mode with a 5-second busy timeout on each connection.
While the database is open, SQLite may create `-wal` and `-shm` files beside the main
database; keep the containing directory writable and persistent. Do not copy or remove only
the main database file while the web server or collector is connected. A live backup must
use SQLite's online backup mechanism rather than a filesystem copy. WAL is intended for
these same-host processes on a local filesystem, not a network filesystem.

## 2.1 Local SQLite backup and restore tools

`npm run db:backup` creates a consistent SQLite backup under `data/backups/`; pass
`-- --output <file>` to choose another path. `npm run db:restore -- <backup-file>` validates
the backup's integrity and required schema before restoring it. Restore refuses to replace an
existing database unless `--force` is supplied. Stop the web server and collector before
restoring, and verify the restored file with `PRAGMA integrity_check`.

Backups made before the 2026-12-11 Groq source-claim correction may contain the old provider-level
`30 RPM / ~14,400 req/day` claim in `sources.id='src-groq-pricing'`. After restoring such a
backup, check that row's `claim_supported`; restores do not rewrite it automatically.

Backups contain the full database, including admin usernames recorded in verification
history. Keep them private. These commands do not configure off-host storage, retention, or
scheduling. Production backup storage and running a restore on the production host require
separate owner approval.

For a restore drill, use disposable database and backup paths: create a backup of a disposable
seeded database, set `FREEAI_DB_PATH` to a different temporary target, restore without
`--force`, and check the restored database's integrity and representative row counts. Do not
perform the drill against the production database. The automated drill is
`npm test -- src/lib/__tests__/db-tools.test.ts`; it seeds only a temporary database, exercises
backup during an open write transaction, and checks integrity and row counts after restore.

For seed/frozen catalog remediation, take a database backup before live collection, then run the
collectors before considering unsupported rows for unlisting:

```bash
npm run db:backup
flock -n data/.collect.lock npm run collect:all
flock -n data/.collect.lock npm run catalog:unlist-seed-routes       # read-only plan
flock -n data/.collect.lock npm run catalog:unlist-seed-routes -- --apply
```

The `--apply` command creates and validates another private backup immediately before the
change, sets eligible active seed/frozen routes inactive, appends an audit row, and preserves
their original status, verification labels, source links, and prior history. It does not turn
them into “removed” provider events or delete records. Run from `/opt/freeai` with the normal
production environment; do not skip the live collector pass.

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

`npm run collect:health` is a read-only check for all registered collectors. It exits
non-zero if a collector has no successful run, its last success is at least six hours old,
or its last three non-dry runs all failed. It reports each collector and the age of its last
successful data; the deployment smoke test and admin badges use the same check. This command
is not scheduled automatically. Connecting it to a host monitor or notifier requires separate
owner approval.

The public data banner shows the age of each collector's latest fully successful, non-dry-run
`finished_at`. It switches to a warning tone at six hours; partial, failed, and dry-run results
do not reset the displayed freshness. The page exposes only provider names and relative ages,
not collector error messages or run summaries.

### Manual source-link checks

`npm run check:sources` checks stored source URLs sequentially, with a one-second delay between
HTTP requests and a ten-second request timeout. It uses `HEAD`, falling back to a ranged `GET`
when `HEAD` is unsupported. The checker permits only credential-free HTTP(S) URLs, rejects
private/reserved IPs, pins each request to a validated public DNS result, and revalidates
redirects. It sends no authentication headers; console output omits URL paths and query strings.

`npm run check:sources -- --dry-run` still makes the rate-limited network requests, but does
not record check outcomes. A normal run updates each source's check time and outcome through the
source-check sink. HTTP 404/410 and definitive DNS-not-found results count as broken; a
`broken_source` warning appears in the admin data-quality list after two consecutive broken
checks. HTTP 403/429 and other uncertain outcomes are recorded as unknown and do not create
that warning. This command is not installed in the scheduler; production scheduling or
notifier integration requires separate owner approval.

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

## 6. Cross-process route cache

`buildFreeAccessRoutes()` caches results in an in-memory module singleton **inside the running
`next start` process**. Before using that cache, it reads SQLite's lightweight
`PRAGMA data_version` on the same connection. A commit from another connection (including the
separate `tsx` collector process) invalidates the cached routes on the next request; in-process
mutations still invalidate it explicitly. The cache check performs one `data_version` query per
call, and a web-service restart is no longer required just to refresh routes after collection.

The success-only restart in the reference collector unit below is now optional for cache
freshness and remains as a conservative example. Do not remove a restart from a deployed host
unit without owner approval.

```bash
flock -n data/.collect.lock npm run collect:all && systemctl restart freeai
```

Each `next start` instance keeps its own process-local cache and independently observes commits
to the shared database.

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
# Overlap protection via flock. The restart is retained here as a conservative reference;
# the route cache now detects collector commits and does not require it for freshness.
ExecStart=/usr/bin/flock -n /opt/freeai/data/.collect.lock /bin/bash -c 'cd /opt/freeai && /usr/bin/npm run collect:all; rc=$?; if [ $rc -eq 0 ]; then /usr/bin/sudo /usr/bin/systemctl restart freeai || true; fi; exit $rc'
```

**Reference restart semantics:** the `ExecStart` runs
`collect:all` under a `flock`, captures its exit code, and restarts `freeai` **only if** the
collect exited **0** (the restart is best-effort — `|| true` — so a restart failure never masks a
successful collect). This is no longer needed for route-cache freshness, but remains in this
reference unit; changing the deployed unit requires owner approval. So:
- a **successful/partial** collect (exit 0) → `freeai` is restarted, clearing the stale
  process memory, although the route cache now refreshes on the next request without this;
- a **failed** collect (non-zero) or a **locked-out** `flock -n` (non-zero) → the unit is
  marked failed and **`freeai` is NOT restarted**.

This preserves the existing success-only restart behavior. Restarting is no longer required
solely to refresh routes; the timer just needs the service name. A `.timer` unit can look like:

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

From the authorized Windows runner, use the configured SSH alias `freemodelwatch` (not the
public web hostname) to run the read-only smoke test against the local app origin. The script
never prints secret values. For approved broker-enabled production:

```powershell
ssh freemodelwatch 'cd /opt/freeai && sudo npm run smoke:deploy -- --base-url http://localhost:3000 --expect-agent-auth enabled --expect-agent-auth-mode broker-rs256'
```

For a deployment intentionally configured with broker authentication disabled, use this
separately labeled expectation instead:

```powershell
ssh freemodelwatch 'cd /opt/freeai && sudo npm run smoke:deploy -- --base-url http://localhost:3000 --expect-agent-auth disabled'
```

Do not add `--collector` or `--restart` to a read-only release verification; those opt-in checks
run a collector or restart the web service.

It reports PASS/FAIL/SKIP for: required/optional env config, public endpoint availability,
database health and collector freshness, `/admin` withholding its admin UI without valid
credentials (HTTP 401), admin auth
with valid/invalid credentials (when `SMOKE_ADMIN_PASSWORD` is set), the `collect:all`
exit-code contract (`--collector`), systemd unit/timer structure and activity (`--unit freeai`),
and DB persistence across a web restart (`--restart`). Non-destructive by default.

## 9. Production deployment (verified baseline)

This section records the **known-good production state** as the canonical reference. Treat it
as the baseline; do not change it as part of documentation/config work.

- **Host**: Oracle Cloud Ubuntu VM (Always Free, $0). Project path `/opt/freeai`.
- **Canonical URL**: `https://freeai.today/` (`/` redirects to `/dashboard`; the dashboard
  page returns HTTP 200).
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
5. **Admin auth hardening (from the 2026-08-22 security audit, see §13). RESOLVED in code.**
   A separate in-memory limiter allows 10 failed attempts per trusted client IP per 15 minutes
   across `/admin`, `/admin/*`, `/api/admin/*`, and `/api/verification-queue`; subsequent attempts
   receive 429 with `Retry-After`. Missing credentials on protected API routes are counted too.
   Structured failure logs include IP, path, and timestamp, never submitted credentials. Valid
   admin authentication does not consume the budget. Admin fetch requests still suppress the
   browser Basic Auth challenge; the former preview-gate flow is now archived and inactive.
   This limiter is process-local, like the public API limiter.
6. **Caddy access logging (from the 2026-08-22 audit).** Caddy currently keeps no access logs
   (`/var/log/caddy` is empty; no `log` directive in the Caddyfile). The application now emits
   structured, request-ID-correlated records for API handlers and API responses it rejects;
   those do not cover static traffic or provide reverse-proxy connection details. Once this code
   is deployed, the `x-request-id` response header can correlate an API failure with `freeai`
   service logs. Enabling Caddy access logging (journald is sufficient) remains a separate
   infrastructure change.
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

From the authorized Windows runner, use the configured SSH alias `freemodelwatch`; it is an SSH
config alias, not the public web hostname. Fetch `main`, verify the fetched SHA is the approved
release commit, then update the server checkout and dependencies:

```powershell
ssh freemodelwatch 'cd /opt/freeai && git fetch origin main'
ssh freemodelwatch 'git -C /opt/freeai rev-parse origin/main'
# Continue only after confirming the output is the exact approved release SHA.
ssh freemodelwatch 'git -C /opt/freeai reset --hard origin/main'
ssh freemodelwatch 'cd /opt/freeai && npm ci'
```

`npm ci` refreshes the locked production dependencies, including `jose` used by the broker
verifier.

`reset --hard` rewrites only tracked files. These **server-only** resources are left
untouched (Git does not manage them):

- `.env.local` — server-only secrets (never committed, never in CI)
- `data/freeai.db` — the server-local SQLite database
- `freeai.timer` / `freeai-collect.service` — server-local scheduler units
- Caddy (`/etc/caddy/Caddyfile`) and Cloudflare — server-side, outside the repo

#### When is a rebuild/restart required?

Only for **application source changes**:

```powershell
ssh freemodelwatch 'cd /opt/freeai && sudo npm run build'
ssh freemodelwatch 'cd /opt/freeai && sudo chown -R ubuntu:ubuntu .next'
ssh freemodelwatch 'sudo systemctl restart freeai.service'
```

On the current host, `.env.local` is intentionally `root:root` with mode `0600`, while the
`freeai` service runs as `ubuntu`. Build with `sudo` so Next.js can read the environment file;
then return ownership of the build output to the service account so it can update runtime caches.
Do not loosen `.env.local` permissions.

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
- After a **successful** collect (exit 0), the current unit's `ExecStartPost` runs
  `systemctl restart freeai`. The cache also refreshes on the next request without this restart.
  A failed or locked-out run does **not** restart the web service.
- **Inspect status / logs:**
  ```bash
  systemctl status freeai.timer freeai-collect.service freeai
  systemctl list-timers freeai.timer
  journalctl -u freeai-collect.service -u freeai --since "2 hours ago"
  ```

### 12.4 Post-deploy smoke test

`scripts/deploy-smoke.ts` (run via `npm run smoke:deploy`) is a safe, read-only
verification of a deployed instance. It checks env config, the root redirect to
`/dashboard`, public-endpoint HTTP status (`/dashboard`, `/api/models/free`, `/models`,
`/api/providers`), `/api/health`,
that unauthenticated `/admin` does not return the admin UI, DB readability, **live-provider coverage** (`/api/models/free`
must include `openrouter`, `google`, and `groq`), and systemd unit/timer
structure. It also checks registered collector freshness and recent failures with
the same read-only logic as `npm run collect:health`. The public health-endpoint
check must succeed without preview credentials. It never prints secrets and is
non-destructive by default.

Run it from the authorized Windows runner via `freemodelwatch`; it targets the server's local
origin behind Caddy. The script reads the protected `.env.local` but never prints secret values;
do not loosen the file's permissions. The production expectation is enabled broker auth in
`broker-rs256` mode:

```powershell
ssh freemodelwatch 'cd /opt/freeai && sudo npm run smoke:deploy -- --base-url http://localhost:3000 --expect-agent-auth enabled --expect-agent-auth-mode broker-rs256'
```

For an intentionally disabled-auth deployment, use `--expect-agent-auth disabled` instead, as
shown in §8. The smoke checks unauthenticated `/admin`; separately verify that the
unauthenticated verification-queue GET is rejected:

```powershell
ssh freemodelwatch 'curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/api/verification-queue'
```

Expect HTTP 401. For the positive broker read check, use the already-approved Windows broker
tool/client: in the same OpenCode session, use the `freeai-admin` MCP server and call its
read-only `freeai-admin_get_verification_queue` operation once. It uses the existing broker
authorization; do not manually construct a request. A pass is a successful authenticated read
(HTTP 200), with no need to inspect or reproduce the returned queue contents. Do not export,
copy, paste, log, or transfer the bearer token to SSH, a shell, or chat. Record the release SHA
and that the authenticated read passed, without its response body. If the MCP server or
operation is unavailable, or the call fails, record the exact blocker/error with the release
SHA; do not substitute a manual bearer-token request. The application marks this response
`Cache-Control: no-store`; the broker client may not expose the raw response header. Broker
access remains read-only, and owner Basic Auth remains independent.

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
