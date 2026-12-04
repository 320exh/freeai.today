import { NextResponse, type NextRequest } from "next/server";
import {
  verifyBasicAuth,
  unauthorizedResponse,
} from "@/lib/auth";
import { RateLimiter, RATE_LIMIT_OPTIONS, extractClientIp, type RateLimitResult } from "@/lib/rate-limit";
import { createRequestId, logServerEvent, REQUEST_ID_HEADER } from "@/lib/server-logger";
import {
  constructionPage,
  isPreviewPasscodeConfigured,
  safePreviewReturnTo,
  verifyPreviewBasicAuth,
} from "@/lib/private-preview-mode";

export const runtime = "nodejs";

// TEMPORARY PRIVATE PREVIEW: remove the whole-site gate below and restore
// route-specific matchers when the site is ready to be public again. Keep the
// reusable screen/passcode helpers in src/lib/private-preview-mode.ts; see
// PRIVATE_PREVIEW_MODE.md before removing this wiring.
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
  const passcodeConfigured = isPreviewPasscodeConfigured();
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

    const destination = safePreviewReturnTo(request.nextUrl.searchParams.get("returnTo"), request.nextUrl.origin);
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
