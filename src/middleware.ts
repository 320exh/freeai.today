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
    <title>FreeAI.today — Under construction</title>
    <style>
      :root { color-scheme: dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #0a0b0f; color: #e7e9ee; }
      * { box-sizing: border-box; }
      body { min-height: 100vh; margin: 0; display: grid; place-items: center; padding: 24px; }
      main { width: min(100%, 520px); text-align: center; }
      h1 { margin: 0 0 12px; font-size: clamp(2rem, 6vw, 3rem); letter-spacing: -0.04em; }
      p { margin: 0 0 28px; color: #9aa1b0; font-size: 1rem; line-height: 1.6; }
      button { border: 1px solid #6ea8fe; border-radius: 8px; padding: 11px 18px; background: #6ea8fe; color: #06101f; font: inherit; font-weight: 650; cursor: pointer; }
      button:hover { filter: brightness(1.08); }
      button:focus-visible { outline: 3px solid #e7e9ee; outline-offset: 3px; }
    </style>
  </head>
  <body>
    <main>
      <h1>FreeAI.today</h1>
      <p>This site is under construction. Check back soon.</p>
      ${form}
    </main>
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

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const authHeader = request.headers.get("authorization");
  const passcodeConfigured = Boolean(process.env.PREVIEW_PASSCODE);
  const previewAuthenticated = passcodeConfigured && verifyPreviewBasicAuth(authHeader);
  const requestedPath = `${pathname}${request.nextUrl.search}`;
  const returnTo = pathname === "/" ? "/dashboard" : requestedPath;

  // Admin pages remain private even on the public construction screen. Preview
  // credentials first unlock the site; the existing admin credentials still
  // protect admin tools separately.
  if (isAdminPage(pathname)) {
    const username = await verifyBasicAuth(authHeader);
    if (username) {
      const response = NextResponse.next();
      response.headers.set("x-verified-by", username);
      return response;
    }

    if (previewAuthenticated) {
      // Ask for admin credentials only after the preview passcode was accepted.
      const secFetchMode = request.headers.get("sec-fetch-mode");
      const isNavigation = !secFetchMode || secFetchMode === "navigate";
      return unauthorizedResponse(!isNavigation, "FreeAI.today Admin");
    }
    return constructionPage(returnTo);
  }

  // These APIs keep their existing route-level admin authentication.
  if (isAlreadyProtectedAdminApi(pathname)) {
    return NextResponse.next();
  }

  const isUnlockRequest = pathname === "/" && request.nextUrl.searchParams.get("preview") === "unlock";
  if (isUnlockRequest) {
    if (!passcodeConfigured && process.env.NODE_ENV === "production") {
      return new NextResponse("Private preview access is not configured.", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (!previewAuthenticated) {
      // This URL is only submitted by the construction-page form. Always emit
      // the challenge so browser fetch metadata cannot suppress the password prompt.
      return unauthorizedResponse(false, "FreeAI.today Preview Unlock");
    }

    const destination = safeReturnTo(request.nextUrl.searchParams.get("returnTo"), request.nextUrl.origin);
    return NextResponse.redirect(new URL(destination, request.url));
  }

  if (previewAuthenticated) {
    // The original homepage was the dashboard; restore that experience after
    // the owner authenticates while leaving the public root on construction.
    if (pathname === "/") return NextResponse.redirect(new URL("/dashboard", request.url));
  } else if (passcodeConfigured || process.env.NODE_ENV === "production") {
    if (isApiPath(pathname)) {
      return unauthorizedResponse(false, "FreeAI.today Preview Unlock");
    }
    return constructionPage(returnTo);
  }

  // Preserve the existing public API rate limiting once the preview is open.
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
