# Security and access model

This is the canonical description of FreeAI.today's application-level access controls. Keep
route and authentication changes reflected here; other project documents should link here
instead of maintaining separate protected-surface lists.

## Temporary private-preview gate

`src/middleware.ts` currently matches `/:path*`. Preview gating is active in production and
whenever `PREVIEW_PASSCODE` is configured; do not remove or weaken it without explicit owner
approval.

If the site is later opened and this gate is removed, the reusable construction screen,
passcode verifier, and safe return-path helper are kept in `src/lib/private-preview-mode.ts`.
See [`PRIVATE_PREVIEW_MODE.md`](PRIVATE_PREVIEW_MODE.md) for reactivation steps.

- When `PREVIEW_PASSCODE` is set, non-admin pages show the construction screen until preview
  access is granted with HTTP Basic Auth (`preview` / the passcode). The root returns to
  `/dashboard` after unlock.
- In production, the gate remains closed if `PREVIEW_PASSCODE` is missing: public pages remain
  on the construction screen, non-admin `/api/*` requests return `401`, and the unlock request
  returns `503`. A missing passcode never makes the public API open.
- In local development with no preview passcode, the public-site gate is inactive.
- Admin routes use the separate admin credentials and are handled before the non-admin preview
  gate. Valid admin credentials can access `/admin` without first supplying the preview
  passcode.

After preview access is granted, the six read-only public GET routes do not require admin
credentials:

- `/api/models/free`
- `/api/models/{id}`
- `/api/providers`
- `/api/providers/{id}/free-models`
- `/api/harnesses/{id}/free-models`
- `/api/changes`

Whenever the preview gate is active, other non-admin `/api/*` paths are also gated, including
`GET /api/health`. That health route does not require admin credentials after preview access
is granted.

## Admin-protected surfaces

Admin HTTP Basic Auth uses `ADMIN_USERNAME` (default `admin`) and the scrypt value in
`ADMIN_PASSWORD_HASH`. These credentials protect:

- `/admin` and `/admin/*`.
- `/api/admin/*`. The OpenRouter and Gemini collector routes each provide authenticated GET
  run history and POST collection endpoints. Their POST endpoints also validate the request
  origin.
- `GET /api/verification-queue`.
- The mutating server actions `markVerified`, `adminVerifyRoute`, `addAvailability`,
  `reportChange`, and `adminRunCollector`; each calls `requireAdmin()`.

Without valid admin credentials, `/admin` returns the no-index construction page unless valid
preview access was supplied, in which case it challenges separately for admin credentials.
Valid admin credentials can access `/admin` directly. The admin APIs reject requests without
valid admin credentials with `401`; repeated failures can be throttled with `429`.

Groq has no separate admin REST endpoint; it runs through the authenticated `adminRunCollector`
action. Collector commands run locally and bypass HTTP authentication. Automated collector
provenance uses `collector:openrouter`, `collector:google`, and `collector:groq`.
Successful manual verification and data-change actions record the authenticated username in
`verified_by`; collector runs retain the collector identities listed above.

## Rate limits and credential handling

- Failed admin authentication is limited to 10 attempts per client-IP bucket per 15 minutes in
  each application process. Excess attempts receive `429` with `Retry-After`.
- The six public GET API routes above are limited to 60 requests per 10 seconds per client-IP
  bucket when the client IP is available.
- Admin failure logs contain the event, IP, path, and timestamp (plus retry duration for
  throttling), never authorization headers or password material.

## Request correlation and application logs

The application replaces any incoming `x-request-id` with a fresh UUID, forwards it to the
route handler, and returns it in the response header. API completion records are one-line JSON
with `level`, `msg`, `requestId`, `route`, `durationMs`, `method`, and `status`; middleware
responses such as preview-gate, authentication, and rate-limit rejections use the same format.
API error details are logged separately with the same request ID. Search application logs by
the response's `x-request-id` to correlate a client-visible failure.

The logger redacts fields whose names contain `authorization` or `cookie`. Request headers,
query strings, and credentials are not included in API completion records by default. These
application records do not replace reverse-proxy access logs.

HTTP Basic Auth sends credentials with each request. Use HTTPS for deployed access. Do not put
credential values, hashes, or other secrets in repository documentation.
