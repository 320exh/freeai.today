import { NextResponse, type NextRequest } from "next/server";
import { verifyBasicAuth, verifyPreviewBasicAuth, unauthorizedResponse } from "@/lib/auth";
import { RateLimiter, RATE_LIMIT_OPTIONS, extractClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";

// TEMPORARY PRIVATE PREVIEW: remove the whole-site gate below and restore
// route-specific matchers when the site is ready to be public again.
export const config = {
  matcher: ["/:path*"],
};

// Module-level singleton limiter (single Next.js process).
const limiter = new RateLimiter(RATE_LIMIT_OPTIONS);
limiter.startSweep();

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

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Keep the existing admin authentication separate. Admin pages and APIs
  // already have their own Basic Auth checks.
  if (!isAdminPage(pathname) && !isAlreadyProtectedAdminApi(pathname)) {
    const passcodeConfigured = Boolean(process.env.PREVIEW_PASSCODE);
    if (!passcodeConfigured && process.env.NODE_ENV === "production") {
      // Fail closed in production so a missing env setting cannot expose the site.
      return new NextResponse("Private preview access is not configured.", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (passcodeConfigured && !verifyPreviewBasicAuth(request.headers.get("authorization"))) {
      // Suppress the browser prompt for fetches/prefetches; challenge page visits.
      const secFetchMode = request.headers.get("sec-fetch-mode");
      const isNavigation = !secFetchMode || secFetchMode === "navigate";
      return unauthorizedResponse(!isNavigation, "FreeAI.today Preview");
    }
  }

  // Existing admin page authentication — preserved. Covers both the exact
  // "/admin" path and any "/admin/..." subpath.
  if (isAdminPage(pathname)) {
    const authHeader = request.headers.get("authorization");
    const username = await verifyBasicAuth(authHeader);
    if (!username) {
      // Only challenge real document navigations (address bar, clicked links,
      // curl). Next.js strips its internal prefetch headers (next-router-
      // prefetch/rsc) before middleware runs, so prefetch state is not visible
      // here; however every fetch-style request — including Next.js router
      // prefetches — carries Sec-Fetch-Mode != "navigate". A same-origin fetch
      // receiving a Basic challenge makes the browser pop its native sign-in
      // dialog while the visitor is merely viewing a public page, so those
      // requests get a silent 401 instead. Non-browser clients (curl, smoke
      // tests) send no Sec-Fetch headers and are still challenged.
      const secFetchMode = request.headers.get("sec-fetch-mode");
      const isNavigation = !secFetchMode || secFetchMode === "navigate";
      return unauthorizedResponse(!isNavigation);
    }
    const response = NextResponse.next();
    response.headers.set("x-verified-by", username);
    return response;
  }

  // Defense-in-depth: never rate-limit the excluded admin/verification API
  // endpoints, even though the matcher now includes every route for preview.
  if (isAlreadyProtectedAdminApi(pathname)) {
    return NextResponse.next();
  }

  // The whole-site matcher also covers pages and assets. Only apply the
  // existing request limit to the six public API endpoints it was designed for.
  if (!isRateLimitedPublicApi(pathname)) {
    return NextResponse.next();
  }

  // Public API rate limiting (the six verified GET endpoints).
  const ip = extractClientIp(request.headers);
  if (ip) {
    const result = limiter.limit(ip);
    if (result.limited) {
      return new NextResponse(
        JSON.stringify({ error: "rate limit exceeded", retryAfter: result.retryAfterSec }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(result.retryAfterSec),
          },
        }
      );
    }
  } else {
    // Fail open: the origin is Cloudflare-fronted, so CF-Connecting-IP should
    // always be present. Log once per process start would be ideal; here we log
    // on each such request (exceptional condition, should not occur in prod).
    console.warn(
      "[rate-limit] CF-Connecting-IP header missing; failing open (request not " +
        "rate-limited). Verify the origin is still reachable only through Cloudflare."
    );
  }

  return NextResponse.next();
}
