# Security and access model

This is the canonical description of FreeAI.today's application-level access controls. Keep
route and authentication changes reflected here; other project documents should link here
instead of maintaining separate protected-surface lists.

## Archived private-preview mode

The private construction screen and passcode gate are **not active**. The root route redirects
to `/dashboard`, and setting `PREVIEW_PASSCODE` does not change public access. The reusable
screen, passcode verifier, and safe return-path helper remain in
`src/lib/private-preview-mode.ts`; see [`PRIVATE_PREVIEW_MODE.md`](PRIVATE_PREVIEW_MODE.md)
before reactivating them.

The following six read-only GET routes are public and do not require credentials:

- `/api/models/free`
- `/api/models/{id}`
- `/api/providers`
- `/api/providers/{id}/free-models`
- `/api/harnesses/{id}/free-models`
- `/api/changes`

`GET /api/health` is also public. Other API routes follow their own route-level authorization
rules; there is no site-wide preview challenge.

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

## Optional broker read-only access

Broker bearer authentication is disabled unless `FREEAI_AGENT_AUTH_ENABLED` is exactly `true`
and `FREEAI_AGENT_AUTH_MODE` is exactly `broker-rs256`. When enabled, the verifier accepts only
RS256 JWTs signed by a locally configured public JWK, with the configured issuer, audience, and
subject, the exact `freeai:verification:read` scope, a unique `jti`, and a lifetime of at most
five minutes. It does not fetch remote JWKS. Unknown or revoked key IDs and invalid or missing
configuration fail closed.

Middleware and the route handlers both permit broker bearer identities only on `GET
/api/verification-queue`, `GET /api/admin/collect/openrouter`, and `GET
/api/admin/collect/gemini`. Collector POSTs—including `?dryRun=1`—other admin routes, admin
pages, and Server Actions remain Basic-only. The history and queue responses are marked
`Cache-Control: no-store`. Setting the gate to `false` leaves owner Basic Auth independent.
This release does not implement or test the legacy Auth0 agent-token path.

Without valid admin credentials, `/admin` and `/admin/*` return a Basic Auth challenge; fetch
requests receive a JSON `401` without a browser challenge. Valid admin credentials can access
`/admin` directly. The admin APIs reject requests without valid admin credentials with `401`;
repeated failures can be throttled with `429`.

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
responses such as admin-authentication and rate-limit rejections use the same format.
API error details are logged separately with the same request ID. Search application logs by
the response's `x-request-id` to correlate a client-visible failure.

The logger redacts fields whose names contain `authorization` or `cookie`. Request headers,
query strings, and credentials are not included in API completion records by default. These
application records do not replace reverse-proxy access logs.

HTTP Basic Auth sends credentials with each request. Use HTTPS for deployed access. Do not put
credential values, hashes, or other secrets in repository documentation.
