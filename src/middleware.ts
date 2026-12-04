import { NextResponse, type NextRequest } from "next/server";
import {
  verifyBasicAuth,
  verifyPreviewBasicAuth,
  unauthorizedResponse,
} from "@/lib/auth";
import { RateLimiter, RATE_LIMIT_OPTIONS, extractClientIp, type RateLimitResult } from "@/lib/rate-limit";
import { createRequestId, logServerEvent, REQUEST_ID_HEADER } from "@/lib/server-logger";

export const runtime = "nodejs";

// TEMPORARY PRIVATE PREVIEW: remove the whole-site gate below and restore
// route-specific matchers when the site is ready to be public again.
export const config = {
  matcher: ["/:path*"],
};

// Module-level singleton limiter (single Next.js process).
const limiter = new RateLimiter(RATE_LIMIT_OPTIONS);
limiter.startSweep();

const adminAuthLimiter = new RateLimiter({
  ...RATE_LIMIT_OPTIONS,
  max: 10,
  windowMs: 15 * 60 * 1000,
});
adminAuthLimiter.startSweep();

interface AdminAuthAttempt {
  ip: string;
  blockedResponse: Response | null;
}

function beginAdminAuthAttempt(
  request: NextRequest,
  requestId: string,
  startedAt: number,
): AdminAuthAttempt | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Basic ") || verifyPreviewBasicAuth(authHeader)) return null;

  return checkAdminAuthLimit(request, requestId, startedAt);
}

function logAdminAuthEvent(
  event: "admin_auth_failed" | "admin_auth_throttled",
  ip: string,
  pathname: string,
  requestId: string,
  startedAt: number,
  retryAfterSec?: number,
): void {
  logServerEvent("warn", event, {
    requestId,
    route: pathname,
    durationMs: performance.now() - startedAt,
  }, {
    event,
    ip,
    path: pathname,
    timestamp: new Date().toISOString(),
    ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
  });
}

function tooManyAdminAttempts(result: RateLimitResult): Response {
  return NextResponse.json(
    { error: "Too many failed authentication attempts" },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(result.retryAfterSec),
      },
    },
  );
}

function checkAdminAuthLimit(
  request: NextRequest,
  requestId: string,
  startedAt: number,
): AdminAuthAttempt {
  // Only CF-Connecting-IP is trusted by extractClientIp. Requests without it
  // share a bounded "unknown" bucket rather than trusting spoofable headers.
  const ip = extractClientIp(request.headers) ?? "unknown";
  const result = adminAuthLimiter.check(ip);
  if (!result.limited) return { ip, blockedResponse: null };

  logAdminAuthEvent(
    "admin_auth_throttled",
    ip,
    request.nextUrl.pathname,
    requestId,
    startedAt,
    result.retryAfterSec,
  );
  return { ip, blockedResponse: tooManyAdminAttempts(result) };
}

function beginAdminApiAuthAttempt(
  request: NextRequest,
  requestId: string,
  startedAt: number,
): AdminAuthAttempt {
  return checkAdminAuthLimit(request, requestId, startedAt);
}

function recordAdminAuthFailure(
  request: NextRequest,
  ip: string,
  requestId: string,
  startedAt: number,
): Response | null {
  const result = adminAuthLimiter.limit(ip);
  logAdminAuthEvent("admin_auth_failed", ip, request.nextUrl.pathname, requestId, startedAt);
  return result.limited ? tooManyAdminAttempts(result) : null;
}

function isAdminPage(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

// These endpoints already enforce the existing admin Basic Auth themselves.
// Exempting them avoids trying to stack two Basic Auth credentials in one request.
function isAlreadyProtectedAdminApi(pathname: string): boolean {
  return pathname === "/api/verification-queue" ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/");
}

function isRateLimitedPublicApi(pathname: string): boolean {
  return pathname === "/api/changes" ||
    pathname === "/api/providers" ||
    pathname === "/api/models/free" ||
    /^\/api\/providers\/[^/]+\/free-models$/.test(pathname) ||
    /^\/api\/models\/[^/]+$/.test(pathname) ||
    /^\/api\/harnesses\/[^/]+\/free-models$/.test(pathname);
}

function isApprovedPublicGetApi(request: NextRequest): boolean {
  return request.method === "GET" && isRateLimitedPublicApi(request.nextUrl.pathname);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function safeReturnTo(value: string | null, origin: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/dashboard";

  try {
    const target = new URL(value, origin);
    if (target.origin !== origin) return "/dashboard";
    if (target.pathname === "/" && target.searchParams.get("preview") === "unlock") return "/dashboard";
    return target.pathname === "/" ? "/dashboard" : `${target.pathname}${target.search}`;
  } catch {
    return "/dashboard";
  }
}

function constructionPage(returnTo: string): Response {
  const form = `<form action="/" method="get">
    <input type="hidden" name="preview" value="unlock">
    <input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}">
    <button type="submit">Preview the site</button>
  </form>`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <meta name="color-scheme" content="light dark">
    <title>FreeAI.today — Under construction</title>
    <style>
      /* Mirrors the almanac/ledger tokens in src/app/globals.css (self-contained: no app CSS loads here). */
      :root {
        color-scheme: light;
        --bg: #f4f2ec; --fg: #191814; --fg-dim: #55524a; --fg-mute: #6b675e; --border: #dcd8cc;
        --ink: #191814; --ink-contrast: #fdfcf8; --mark: #e2f04b; --mark-ink: #191814;
        --sans: ui-sans-serif, system-ui, "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
        --display: "Iowan Old Style", "Charter", "Bitstream Charter", "Sitka Heading", Cambria, Georgia, serif;
        --mono: ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          color-scheme: dark;
          --bg: #131311; --fg: #ecebe3; --fg-dim: #aaa799; --fg-mute: #9b978a; --border: #2d2c27;
          --ink: #ecebe3; --ink-contrast: #131311; --mark: #d9ee3f; --mark-ink: #131311;
        }
      }
      * { box-sizing: border-box; }
      html { background: var(--bg); color: var(--fg); font-family: var(--sans); -webkit-text-size-adjust: 100%; }
      body { min-height: 100vh; min-height: 100dvh; margin: 0; display: flex; flex-direction: column; -webkit-font-smoothing: antialiased; }
      ::selection { background: var(--mark); color: var(--mark-ink); }
      .frame { width: 100%; max-width: 1400px; margin: 0 auto; padding: 0 24px; }
      header { border-bottom: 1px solid var(--border); }
      header .frame { height: 56px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
      .wordmark { display: inline-flex; align-items: center; white-space: nowrap; font-family: var(--display); font-weight: 600; font-size: 19px; letter-spacing: -0.02em; line-height: 1; }
      .today { display: inline-flex; align-items: center; font-family: var(--mono); font-size: 0.68em; font-weight: 500; letter-spacing: 0; line-height: 1; background: var(--mark); color: var(--mark-ink); padding: 0.12em 0.2em; margin-left: 0.16em; }
      .eyebrow { font-family: var(--mono); font-size: 11px; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-mute); }
      main { flex: 1; display: flex; align-items: center; }
      main .frame { padding-top: 64px; padding-bottom: 64px; }
      .sheet { max-width: 640px; border-top: 1px solid var(--ink); padding-top: 20px; }
      h1 { margin: 16px 0 14px; font-family: var(--display); font-weight: 600; font-size: clamp(2.5rem, 9vw, 4.25rem); line-height: 1.02; letter-spacing: -0.025em; }
      .hero-wordmark { font-size: inherit; letter-spacing: inherit; }
      .hero-wordmark .today { font-size: 0.42em; padding: 0.05em 0.25em; }
      p { margin: 0 0 28px; max-width: 46ch; color: var(--fg-dim); font-size: 16px; line-height: 1.6; }
      form { margin: 0; }
      form button { display: inline-flex; align-items: center; min-height: 40px; padding: 8px 16px; border: 1px solid var(--ink); border-radius: 4px; background: var(--ink); color: var(--ink-contrast); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; transition: background-color 0.12s, color 0.12s; }
      form button::after { content: "\\2192"; margin-left: 8px; }
      form button:hover { background: transparent; color: var(--ink); }
      form button:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; }
      footer { border-top: 1px solid var(--ink); }
      footer .frame { padding-top: 16px; padding-bottom: 16px; }
      @media (max-width: 640px) {
        .frame { padding: 0 16px; }
        main { align-items: flex-start; }
        main .frame { padding-top: 40px; padding-bottom: 40px; }
        p { font-size: 15px; }
        form button { width: 100%; justify-content: center; }
      }
      @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
    </style>
  </head>
  <body>
    <header>
      <div class="frame">
        <span class="wordmark">FreeAI<span class="today">.today</span></span>
        <span class="eyebrow">Private preview</span>
      </div>
    </header>
    <main>
      <div class="frame">
        <div class="sheet">
          <div class="eyebrow">Status · Under construction</div>
          <h1><span class="wordmark hero-wordmark">FreeAI<span class="today">.today</span></span></h1>
          <p>This site is under construction. Check back soon.</p>
          ${form}
        </div>
      </div>
    </main>
    <footer>
      <div class="frame"><span class="eyebrow">freeai.today</span></div>
    </footer>
  </body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function continueWithRequestId(request: NextRequest, requestId: string): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

function finishMiddlewareResponse(
  response: Response,
  request: NextRequest,
  requestId: string,
  startedAt: number,
): Response {
  response.headers.set(REQUEST_ID_HEADER, requestId);
  if (isApiPath(request.nextUrl.pathname)) {
    logServerEvent(response.status >= 500 ? "error" : "info", "API request", {
      requestId,
      route: request.nextUrl.pathname,
      durationMs: performance.now() - startedAt,
    }, {
      method: request.method,
      status: response.status,
    });
  }
  return response;
}

export async function middleware(request: NextRequest) {
  const requestId = createRequestId();
  const startedAt = performance.now();
  const { pathname } = request.nextUrl;
  const authHeader = request.headers.get("authorization");
  const isApprovedPublicGet = isApprovedPublicGetApi(request);
  const passcodeConfigured = Boolean(process.env.PREVIEW_PASSCODE);
  const previewAuthenticated = passcodeConfigured && verifyPreviewBasicAuth(authHeader);
  const requestedPath = `${pathname}${request.nextUrl.search}`;
  const returnTo = pathname === "/" ? "/dashboard" : requestedPath;

  // Admin pages remain private even on the public construction screen. Preview
  // credentials first unlock the site; the existing admin credentials still
  // protect admin tools separately.
  if (isAdminPage(pathname)) {
    const attempt = beginAdminAuthAttempt(request, requestId, startedAt);
    if (attempt?.blockedResponse) {
      return finishMiddlewareResponse(attempt.blockedResponse, request, requestId, startedAt);
    }

    const username = await verifyBasicAuth(authHeader);
    if (username) {
      const response = continueWithRequestId(request, requestId);
      response.headers.set("x-verified-by", username);
      return finishMiddlewareResponse(response, request, requestId, startedAt);
    }

    if (attempt) {
      const rateLimitResponse = recordAdminAuthFailure(request, attempt.ip, requestId, startedAt);
      if (rateLimitResponse) {
        return finishMiddlewareResponse(rateLimitResponse, request, requestId, startedAt);
      }
    }

    if (previewAuthenticated) {
      // Ask for admin credentials only after the preview passcode was accepted.
      const secFetchMode = request.headers.get("sec-fetch-mode");
      const isNavigation = !secFetchMode || secFetchMode === "navigate";
      return finishMiddlewareResponse(
        unauthorizedResponse(!isNavigation, "FreeAI.today Admin"),
        request,
        requestId,
        startedAt,
      );
    }
    return finishMiddlewareResponse(constructionPage(returnTo), request, requestId, startedAt);
  }

  // These APIs keep their existing route-level admin authentication.
  if (isAlreadyProtectedAdminApi(pathname)) {
    const attempt = beginAdminApiAuthAttempt(request, requestId, startedAt);
    if (attempt?.blockedResponse) {
      return finishMiddlewareResponse(attempt.blockedResponse, request, requestId, startedAt);
    }
    const username = await verifyBasicAuth(authHeader);
    if (!username) {
      return finishMiddlewareResponse(
        recordAdminAuthFailure(request, attempt.ip, requestId, startedAt) ?? unauthorizedResponse(),
        request,
        requestId,
        startedAt,
      );
    }
    return continueWithRequestId(request, requestId);
  }

  const isUnlockRequest = pathname === "/" && request.nextUrl.searchParams.get("preview") === "unlock";
  if (isUnlockRequest) {
    if (!passcodeConfigured && process.env.NODE_ENV === "production") {
      return finishMiddlewareResponse(
        new NextResponse("Private preview access is not configured.", {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        }),
        request,
        requestId,
        startedAt,
      );
    }
    if (!previewAuthenticated) {
      // This URL is only submitted by the construction-page form. Always emit
      // the challenge so browser fetch metadata cannot suppress the password prompt.
      return finishMiddlewareResponse(
        unauthorizedResponse(false, "FreeAI.today Preview Unlock"),
        request,
        requestId,
        startedAt,
      );
    }

    const destination = safeReturnTo(request.nextUrl.searchParams.get("returnTo"), request.nextUrl.origin);
    return finishMiddlewareResponse(
      NextResponse.redirect(new URL(destination, request.url)),
      request,
      requestId,
      startedAt,
    );
  }

  // The approved public GET APIs skip only the preview challenge; they still
  // pass through the public API rate limiter below.
  if (previewAuthenticated) {
    // The original homepage was the dashboard; restore that experience after
    // the owner authenticates while leaving the public root on construction.
    if (pathname === "/") {
      return finishMiddlewareResponse(
        NextResponse.redirect(new URL("/dashboard", request.url)),
        request,
        requestId,
        startedAt,
      );
    }
  } else if ((passcodeConfigured || process.env.NODE_ENV === "production") && !isApprovedPublicGet) {
    if (isApiPath(pathname)) {
      return finishMiddlewareResponse(
        unauthorizedResponse(false, "FreeAI.today Preview Unlock"),
        request,
        requestId,
        startedAt,
      );
    }
    return finishMiddlewareResponse(constructionPage(returnTo), request, requestId, startedAt);
  }

  // Preserve the existing public API rate limiting once the preview is open.
  if (!isRateLimitedPublicApi(pathname)) {
    return continueWithRequestId(request, requestId);
  }

  // Public API rate limiting (the six verified GET endpoints).
  const ip = extractClientIp(request.headers);
  if (ip) {
    const result = limiter.limit(ip);
    if (result.limited) {
      return finishMiddlewareResponse(
        new NextResponse(
          JSON.stringify({ error: "rate limit exceeded", retryAfter: result.retryAfterSec }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
              "Retry-After": String(result.retryAfterSec),
            },
          },
        ),
        request,
        requestId,
        startedAt,
      );
    }
  } else {
    // Fail open: the origin is Cloudflare-fronted, so CF-Connecting-IP should
    // always be present. Log once per process start would be ideal; here we log
    // on each such request (exceptional condition, should not occur in prod).
    logServerEvent("warn", "Public API rate limit skipped; client IP header missing", {
      requestId,
      route: pathname,
      durationMs: performance.now() - startedAt,
    }, {
      event: "public_api_rate_limit_ip_missing",
      method: request.method,
    });
  }

  return continueWithRequestId(request, requestId);
}
