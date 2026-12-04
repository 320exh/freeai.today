import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import crypto from "node:crypto";

type MiddlewareFn = (req: NextRequest) => Promise<Response>;

let middlewareFn: MiddlewareFn;

async function callMiddleware(pathname: string, opts: {
  ip?: string | null;
  method?: string;
  extraHeaders?: Record<string, string>;
  authHeader?: string | null;
} = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.ip !== undefined && opts.ip !== null) headers["cf-connecting-ip"] = opts.ip;
  const isAdminProtectedPath =
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/api/verification-queue" ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/");
  if (!isAdminProtectedPath) {
    if (opts.authHeader === undefined) {
      headers["authorization"] = `Basic ${Buffer.from("preview:test-preview-passcode").toString("base64")}`;
    } else if (opts.authHeader) {
      headers["authorization"] = opts.authHeader;
    }
  } else if (opts.authHeader) {
    headers["authorization"] = opts.authHeader;
  }
  Object.assign(headers, opts.extraHeaders ?? {});
  const req = new NextRequest(`https://freeai.today${pathname}`, {
    method: opts.method ?? "GET",
    headers,
  });
  return middlewareFn(req);
}

const PUBLIC_PATHS = [
  "/api/changes",
  "/api/providers",
  "/api/providers/abc123/free-models",
  "/api/models/free",
  "/api/models/abc123",
  "/api/harnesses/abc123/free-models",
];

describe("middleware", () => {
  beforeEach(async () => {
    // Vitest sets NODE_ENV=test itself, which makes RateLimiter.startSweep()
    // a no-op (no dangling timer). Do NOT assign process.env.NODE_ENV here —
    // it is a read-only literal type under the project's tsconfig and the
    // production build type-checks these test files.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    process.env.ADMIN_USERNAME = "admin";
    const salt = "0123456789abcdef0123456789abcdef";
    const derivedKey = crypto.scryptSync("test-password", salt, 64);
    process.env.ADMIN_PASSWORD_HASH = `${salt}:${derivedKey.toString("hex")}`;
    process.env.PREVIEW_PASSCODE = "test-preview-passcode";
    // Import once per test so the module-level limiter is isolated per test
    // but shared across calls within the test (state must accumulate).
    vi.resetModules();
    const mod = await import("@/middleware");
    middlewareFn = mod.middleware;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("allows public requests below the limit", async () => {
    for (let i = 0; i < 50; i++) {
      const res = await callMiddleware("/api/changes", { ip: "203.0.113.7" });
      expect(res.status).toBe(200);
    }
  });

  it("overwrites an incoming request ID and forwards its generated ID to the route", async () => {
    const response = await callMiddleware("/api/health", {
      extraHeaders: { "x-request-id": "client-chosen-id" },
    });
    const requestId = response.headers.get("x-request-id");

    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(requestId).not.toBe("client-chosen-id");
    expect(response.headers.get("x-middleware-request-x-request-id")).toBe(requestId);
  });

  it("logs early API responses with the same response request ID", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await callMiddleware("/api/health", {
      authHeader: null,
      extraHeaders: { "x-request-id": "client-chosen-id" },
    });
    const requestId = response.headers.get("x-request-id");
    const record = info.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((entry) => entry.msg === "API request");

    expect(response.status).toBe(401);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(requestId).not.toBe("client-chosen-id");
    expect(record).toMatchObject({
      level: "info",
      requestId,
      route: "/api/health",
      status: 401,
    });
    expect(typeof record?.durationMs).toBe("number");
  });

  it("shows the construction page with an unlock button on every public page path", async () => {
    const paths = [
      "/",
      "/dashboard",
      "/models",
      "/models/example",
      "/robots.txt",
      "/sitemap.xml",
      "/_next/static/chunks/app.js",
    ];

    for (const path of paths) {
      const res = await callMiddleware(path, { authHeader: null });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("This site is under construction.");
      expect(html).toContain("<button type=\"submit\">Preview the site</button>");
      expect(html).toContain('<span class="wordmark">FreeAI<span class="today">.today</span></span>');
      expect(html).toContain('<h1><span class="wordmark hero-wordmark">FreeAI<span class="today">.today</span></span></h1>');
      expect(html).toContain("font-size: 0.42em; font-weight: 500;");
      expect(html).toContain("transform: translateY(0.08em);");
      expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    }
  });

  it("uses a root Basic Auth challenge from the construction-page button and returns to the requested path", async () => {
    const invalidAuth = `Basic ${Buffer.from("preview:wrong-passcode").toString("base64")}`;
    const rejected = await callMiddleware("/?preview=unlock&returnTo=%2Fmodels%3Fq%3Dfree", {
      authHeader: invalidAuth,
    });
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Preview Unlock"');

    const accepted = await callMiddleware("/?preview=unlock&returnTo=%2Fmodels%3Fq%3Dfree");
    expect(accepted.status).toBe(307);
    expect(accepted.headers.get("Location")).toBe("https://freeai.today/models?q=free");
  });

  it("sends authenticated visits to the old homepage to the restored dashboard route", async () => {
    const res = await callMiddleware("/");
    expect(res.status).toBe(307);
    expect(res.headers.get("Location")).toBe("https://freeai.today/dashboard");
  });

  it("protects public APIs while returning the construction page for public pages", async () => {
    const page = await callMiddleware("/dashboard", { authHeader: null });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("under construction");
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    expect(page.headers.get("Cache-Control")).not.toMatch(/public/i);

    const api = await callMiddleware("/api/health", { authHeader: null });
    expect(api.status).toBe(401);
    expect(api.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Preview Unlock"');
    expect(api.headers.get("Cache-Control") ?? "").not.toMatch(/public/i);

    const health = await callMiddleware("/api/health", { authHeader: null });
    expect(health.status).toBe(401);
    expect(health.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Preview Unlock"');
    expect(health.headers.get("Cache-Control") ?? "").not.toMatch(/public/i);
  });

  it("allows unauthenticated GETs only for the six approved public API paths", async () => {
    for (const path of PUBLIC_PATHS) {
      const response = await callMiddleware(path, { authHeader: null });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("WWW-Authenticate"), path).toBeNull();
    }
  });

  it("keeps other API paths and non-GET methods behind the preview gate", async () => {
    const requests = [
      { path: "/api/health" },
      { path: "/api/models/abc123/extra" },
      { path: "/api/providers/abc123/free-models/extra" },
      { path: "/api/changes", method: "POST" },
      { path: "/api/providers", method: "HEAD" },
    ];

    for (const { path, method } of requests) {
      const response = await callMiddleware(path, { authHeader: null, method });
      expect(response.status, `${method ?? "GET"} ${path}`).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Preview Unlock"');
    }
  });

  it("allows valid preview credentials on app pages without applying API rate limits", async () => {
    for (let i = 0; i < 80; i++) {
      const res = await callMiddleware("/dashboard", { ip: "203.0.113.7" });
      expect(res.status).toBe(200);
    }
  });

  it("always challenges at the unlock endpoint, regardless of fetch metadata", async () => {
    const invalidAuth = `Basic ${Buffer.from("preview:wrong-passcode").toString("base64")}`;
    const res = await callMiddleware("/?preview=unlock&returnTo=%2Fdashboard", {
      authHeader: invalidAuth,
      extraHeaders: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Preview Unlock"');
  });

  it("returns 429 with JSON body and Retry-After once the limit is exceeded", async () => {
    const ip = "203.0.113.7";
    for (let i = 0; i < 60; i++) {
      expect((await callMiddleware("/api/changes", { ip })).status).toBe(200);
    }
    const rejected = await callMiddleware("/api/changes", { ip });
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    const body = await rejected.json();
    expect(body).toEqual({ error: "rate limit exceeded", retryAfter: expect.any(Number) });
    expect(typeof rejected.headers.get("Retry-After")).toBe("string");
    expect(Number(rejected.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  });

  it("shares the limit across all covered public endpoints for the same IP", async () => {
    const ip = "203.0.113.7";
    const paths = [
      "/api/changes",
      "/api/providers",
      "/api/providers/abc/free-models",
      "/api/models/free",
      "/api/models/abc",
      "/api/harnesses/abc/free-models",
    ];
    let count = 0;
    for (const p of paths) {
      for (let i = 0; i < 10; i++) {
        expect((await callMiddleware(p, { ip })).status).toBe(200);
        count++;
      }
    }
    expect(count).toBe(60);
    // The 61st request from the same IP, on any covered endpoint, is limited.
    const blocked = await callMiddleware("/api/changes", { ip });
    expect(blocked.status).toBe(429);
  });

  it("keeps separate client IPs in separate buckets", async () => {
    for (let i = 0; i < 60; i++) {
      expect((await callMiddleware("/api/changes", { ip: "203.0.113.7" })).status).toBe(200);
    }
    expect((await callMiddleware("/api/changes", { ip: "203.0.113.7" })).status).toBe(429);
    expect((await callMiddleware("/api/changes", { ip: "198.51.100.9" })).status).toBe(200);
  });

  it("limits based on CF-Connecting-IP even when X-Forwarded-For is spoofed", async () => {
    const ip = "203.0.113.7";
    for (let i = 0; i < 60; i++) {
      await callMiddleware("/api/changes", { ip, extraHeaders: { "x-forwarded-for": "1.2.3.4" } });
    }
    const blocked = await callMiddleware("/api/changes", { ip, extraHeaders: { "x-forwarded-for": "9.9.9.9" } });
    expect(blocked.status).toBe(429);
  });

  it("trusts ONLY CF-Connecting-IP and fails open when it is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await callMiddleware("/api/changes", {
      ip: null,
      extraHeaders: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8" },
    });
    expect(res.status).toBe(200); // fails open, not limited
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not consume the failure budget for valid admin API authentication", async () => {
    const paths = ["/api/verification-queue", "/api/admin/collect/gemini", "/api/admin/collect/openrouter"];
    const validAuth = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
    for (const p of paths) {
      for (let i = 0; i < 12; i++) {
        const res = await callMiddleware(p, { ip: "203.0.113.7", authHeader: validAuth });
        expect(res.status).toBe(200);
      }
    }
  });

  it("shows the construction page at /admin until the existing admin login is used", async () => {
    const res = await callMiddleware("/admin/secret", { ip: "203.0.113.7" });
    expect(res.status).toBe(200);
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    expect(await res.text()).toContain("under construction");
  });

  it("asks for admin credentials after a successful preview unlock", async () => {
    const res = await callMiddleware("/admin", {
      ip: "203.0.113.7",
      authHeader: `Basic ${Buffer.from("preview:test-preview-passcode").toString("base64")}`,
      extraHeaders: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("suppresses admin challenge for fetch-style requests after preview unlock", async () => {
    const res = await callMiddleware("/admin", {
      ip: "203.0.113.7",
      authHeader: `Basic ${Buffer.from("preview:test-preview-passcode").toString("base64")}`,
      extraHeaders: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", "rsc": "1" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("still authenticates fetch-style requests when valid credentials are present", async () => {
    const validAuth = "Basic " + Buffer.from("admin:test-password").toString("base64");
    const res = await callMiddleware("/admin", {
      ip: "203.0.113.7",
      authHeader: validAuth,
      extraHeaders: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-verified-by")).toBe("admin");
  });

  it("preserves /admin/* authentication (accepts valid credentials)", async () => {
    const validAuth = "Basic " + Buffer.from("admin:test-password").toString("base64");
    const res = await callMiddleware("/admin/secret", { ip: "203.0.113.7", authHeader: validAuth });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-verified-by")).toBe("admin");
  });

  it("does not consume the failure budget for valid admin page authentication", async () => {
    const validAuth = "Basic " + Buffer.from("admin:test-password").toString("base64");
    for (let i = 0; i < 12; i++) {
      const res = await callMiddleware("/admin/secret", { ip: "203.0.113.7", authHeader: validAuth });
      expect(res.status).toBe(200);
    }
  });

  it("throttles failed admin attempts across protected routes without logging credentials", async () => {
    const ip = "203.0.113.77";
    const failedAuth = `Basic ${Buffer.from("admin:private-test-password").toString("base64")}`;
    const validAuth = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const paths = [
      "/admin",
      "/api/verification-queue",
      "/api/admin/collect/openrouter",
      "/api/admin/collect/gemini",
    ];

    for (let index = 0; index < 9; index++) {
      const response = await callMiddleware(paths[index % paths.length], { ip, authHeader: failedAuth });
      expect(response.status).not.toBe(429);
    }

    // Successful authentication does not consume one of the ten failure slots.
    expect((await callMiddleware("/admin", { ip, authHeader: validAuth })).status).toBe(200);

    const tenthFailure = await callMiddleware("/api/verification-queue", { ip, authHeader: failedAuth });
    expect(tenthFailure.status).not.toBe(429);
    const failureLogs = log.mock.calls
      .map(([entry]) => String(entry))
      .filter((entry) => entry.includes('"event":"admin_auth_failed"'));
    expect(failureLogs).toHaveLength(10);

    for (const line of failureLogs) {
      const record = JSON.parse(line) as Record<string, unknown> & {
        event: string;
        ip: string;
        path: string;
        timestamp: string;
      };
      expect(record).toMatchObject({ event: "admin_auth_failed", ip });
      expect(record.level).toBe("warn");
      expect(record.msg).toBe("admin_auth_failed");
      expect(record.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(record.route).toBe(record.path);
      expect(typeof record.durationMs).toBe("number");
      expect(record.path).toMatch(/^\/(admin|api\/)/);
      expect(record.timestamp).toBe("2026-01-01T00:00:00.000Z");
      expect(line).not.toContain("private-test-password");
      expect(line).not.toContain(Buffer.from("admin:private-test-password").toString("base64"));
      expect(line.toLowerCase()).not.toContain("authorization");
    }

    const blocked = await callMiddleware("/api/admin/collect/gemini", { ip, authHeader: validAuth });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("900");
    expect(await blocked.json()).toEqual({ error: "Too many failed authentication attempts" });
  });

  it("counts and logs missing admin API credentials without logging submitted headers", async () => {
    const ip = "203.0.113.79";
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});

    for (let index = 0; index < 10; index++) {
      const response = await callMiddleware("/api/verification-queue", { ip });
      expect(response.status).toBe(401);
    }

    const failedLogs = log.mock.calls
      .map(([entry]) => String(entry))
      .filter((entry) => entry.includes('"event":"admin_auth_failed"'));
    expect(failedLogs).toHaveLength(10);
    for (const line of failedLogs) {
      expect(JSON.parse(line)).toMatchObject({
        event: "admin_auth_failed",
        ip,
        path: "/api/verification-queue",
        timestamp: "2026-01-01T00:00:00.000Z",
      });
      expect(line.toLowerCase()).not.toContain("authorization");
    }

    const validAuth = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
    const blocked = await callMiddleware("/api/verification-queue", { ip, authHeader: validAuth });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("900");
  });

  it("re-allows admin authentication after the failure window expires", async () => {
    const ip = "203.0.113.78";
    const failedAuth = `Basic ${Buffer.from("admin:wrong-password").toString("base64")}`;
    const validAuth = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
    for (let index = 0; index < 10; index++) {
      await callMiddleware("/api/verification-queue", { ip, authHeader: failedAuth });
    }

    expect((await callMiddleware("/admin", { ip, authHeader: validAuth })).status).toBe(429);
    vi.setSystemTime(new Date("2026-01-01T00:15:00.001Z"));
    const allowed = await callMiddleware("/admin", { ip, authHeader: validAuth });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("x-verified-by")).toBe("admin");
  });

  it("matches the six verified public endpoints (does not error on them)", async () => {
    for (const p of PUBLIC_PATHS) {
      const res = await callMiddleware(p, { ip: "203.0.113.7" });
      expect([200, 429]).toContain(res.status); // within limiter bounds, never 404/500
    }
  });
});
