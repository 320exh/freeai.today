# Re-enable the private construction/preview mode

This guide is for **freeai.today only**. It preserves how to bring back the current
construction screen and passcode gate if they are removed when the public site opens.

## Reusable source

Keep [`src/lib/private-preview-mode.ts`](src/lib/private-preview-mode.ts). It contains:

- The self-contained construction page HTML/CSS and current FreeAI.today wordmark.
- The HTTP Basic Auth verifier for username `preview` and `PREVIEW_PASSCODE`.
- The safe return-path helper that prevents external redirects.

The shared Basic Auth header parser is in [`src/lib/basic-auth.ts`](src/lib/basic-auth.ts).
While the gate is active, [`src/middleware.ts`](src/middleware.ts) wires these helpers
into request handling. The module is intentionally kept separate so the screen and passcode
logic can remain after the route gate is removed.

`src/app/page.tsx` is a separate app-level construction placeholder. Replace that route with
the real homepage when opening the site; keep `src/lib/private-preview-mode.ts` if you want
the private construction gate available for a future launch.

## Current behavior to restore

1. Set `PREVIEW_PASSCODE` in the server's private `.env.local`; never put the passcode or
   another secret in this repository. Production should remain closed if the passcode is
   missing.
2. Gate non-admin site pages before they reach the app, returning
   `constructionPage(returnTo)` for visitors without valid preview credentials.
3. Keep the screen's **Preview the site** form pointed at `/?preview=unlock&returnTo=...`.
   The unlock request challenges with HTTP Basic Auth realm `FreeAI.today Preview Unlock`;
   credentials use username `preview` and the configured passcode. On success, validate
   `returnTo` with `safePreviewReturnTo`; `/` returns to `/dashboard`.
4. Preserve the separate admin credentials and admin/API protection. Keep the six approved
   read-only public GET APIs and their rate limits consistent with
   [`SECURITY.md`](SECURITY.md).
5. Keep the construction response `no-store` and `noindex, nofollow`. Run the middleware and
   security tests, typecheck, and production build before deploying.

The current gate fails closed in production when no passcode is configured. In local
development, it is inactive when no passcode is set. Do not make production access public
by simply deleting the environment variable.

## Next.js version note

This project uses Next.js 16. Its current `src/middleware.ts` implementation still works, but
the convention is deprecated. If reintroducing the gate after removing it, wire the preserved
helpers into `src/proxy.ts` using the current Proxy convention rather than blindly restoring an
old Middleware file. See the
[Next.js Proxy guide](https://nextjs.org/docs/app/getting-started/proxy).

For a production build/restart, follow the current permission-safe procedure in
[`DEPLOY.md`](DEPLOY.md#122-production-update-git-pull-not-scp).
