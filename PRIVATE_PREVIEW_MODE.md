# Archived private construction/preview mode

This guide is for **freeai.today only**. The construction screen and passcode gate are
currently inactive; this page records how to reactivate the preserved preview experience.

## Reusable source

Keep [`src/lib/private-preview-mode.ts`](src/lib/private-preview-mode.ts). It contains:

- The self-contained construction page HTML/CSS and current FreeAI.today wordmark.
- The HTTP Basic Auth verifier for username `preview` and `PREVIEW_PASSCODE`.
- The safe return-path helper that prevents external redirects.

The shared Basic Auth header parser is in [`src/lib/basic-auth.ts`](src/lib/basic-auth.ts).
These helpers are not wired into active request handling. The module stays separate so it can
be reused without copying the screen markup or passcode implementation.

`src/app/page.tsx` now redirects `/` to the public `/dashboard`.

## Reactivation outline

1. Get explicit owner approval before making the public site private again. Setting
   `PREVIEW_PASSCODE` alone has **no effect** while this mode is inactive.
2. Set `PREVIEW_PASSCODE` in the server's private `.env.local`; never put its value in this
   repository. When reactivating, fail closed in production if the value is missing.
3. Wire the gate into the current Next.js request entry point (`src/proxy.ts` in Next.js 16).
   Return `constructionPage(returnTo)` for unauthenticated non-admin page requests, and keep
   admin page/API protection ahead of the preview gate.
4. Keep the screen's **Preview the site** form pointed at `/?preview=unlock&returnTo=...`.
   The unlock request challenges with HTTP Basic Auth realm `FreeAI.today Preview Unlock`;
   credentials use username `preview` and the configured passcode. On success, validate
   `returnTo` with `safePreviewReturnTo`; `/` returns to `/dashboard`.
5. Keep the six approved read-only public GET APIs available and rate-limited. Gate other
   non-admin API paths and methods as described in [`SECURITY.md`](SECURITY.md).
6. Keep the construction response `no-store` and `noindex, nofollow`. Update the middleware/
   proxy, security-boundary, E2E, and deployment smoke tests; run typecheck and a production
   build before deploying.

The archived flow's intended behavior is to fail closed in production when no passcode is
configured and to remain inactive in local development when no passcode is set. Do not rely
on setting or deleting the environment variable as a substitute for reviewing the route gate.

## Next.js version note

This project uses Next.js 16. Its current `src/middleware.ts` implementation still works, but
the convention is deprecated. If reintroducing the gate after removing it, wire the preserved
helpers into `src/proxy.ts` using the current Proxy convention rather than blindly restoring an
old Middleware file. See the
[Next.js Proxy guide](https://nextjs.org/docs/app/getting-started/proxy).

For a production build/restart, follow the current permission-safe procedure in
[`DEPLOY.md`](DEPLOY.md#122-production-update-git-pull-not-scp).
