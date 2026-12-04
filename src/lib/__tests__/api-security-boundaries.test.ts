import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import crypto from "node:crypto";

const originalEnv = { ...process.env };

function setupTestAuth() {
  process.env.ADMIN_USERNAME = "admin";
  const salt = "0123456789abcdef0123456789abcdef";
  const derivedKey = crypto.scryptSync("test-password", salt, 64);
  process.env.ADMIN_PASSWORD_HASH = `${salt}:${derivedKey.toString("hex")}`;
}

function clearTestAuth() {
  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD_HASH;
}

const validAuthHeader = "Basic YWRtaW46dGVzdC1wYXNzd29yZA=="; // admin:test-password

function createRequest(overrides: { method?: string; origin?: string; referer?: string; auth?: string } = {}): NextRequest {
  const url = "https://example.com/api/admin/collect/openrouter?dryRun=1";
  const headers = new Headers();
  headers.set("host", "example.com");
  if (overrides.origin) headers.set("origin", overrides.origin);
  if (overrides.referer) headers.set("referer", overrides.referer);
  if (overrides.auth) headers.set("authorization", overrides.auth);
  return new NextRequest(url, { method: overrides.method || "POST", headers });
}

describe("API Route Security Boundaries", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    setupTestAuth();

    // Mock collector runs
    vi.mock("@/lib/collectors/run", () => ({
      runOpenRouterCollector: vi.fn().mockResolvedValue({
        status: "success",
        dryRun: true,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        collector: "openrouter",
        modelsDiscovered: 0,
        freeModels: 0,
        newModels: [],
        existingModels: 0,
        changedModels: [],
        newFreeRoutes: [],
        changedFreeRoutes: [],
        reactivatedFreeRoutes: [],
        removedFreeRoutes: [],
        errors: [],
        warnings: [],
        errorMessage: null,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
      }),
      runGeminiCollector: vi.fn().mockResolvedValue({
        status: "success",
        dryRun: true,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        collector: "gemini",
        modelsDiscovered: 0,
        freeModels: 0,
        newModels: [],
        existingModels: 0,
        changedModels: [],
        newFreeRoutes: [],
        changedFreeRoutes: [],
        reactivatedFreeRoutes: [],
        removedFreeRoutes: [],
        errors: [],
        warnings: [],
        errorMessage: null,
        modelsAdded: 0,
        modelsChanged: 0,
        modelsRemoved: 0,
        freeRoutesAdded: 0,
        freeRoutesRemoved: 0,
      }),
    }));

    vi.mock("@/lib/queries", () => ({
      getLastCollectorRuns: vi.fn().mockReturnValue([]),
      getVerificationQueue: vi.fn().mockReturnValue([
        {
          availabilityId: "a1",
          modelId: "m1",
          providerId: "p1",
          modelName: "Model One",
          providerName: "Provider One",
          accessType: "free_tier",
          status: "available",
          confidence: "likely",
          freshness: "live_verified",
          dataOrigin: "seed",
          lastVerifiedAt: null,
          ageDays: 9999,
          reason: "Seed/demo data not yet verified against a live source.",
          urgency: 1,
        },
      ]),
      detectContradictions: vi.fn().mockReturnValue([]),
      detectDataQualityIssues: vi.fn().mockReturnValue([]),
    }));
  });

  afterEach(() => {
    vi.resetModules();
    process.env = originalEnv;
  });

  describe("POST /api/admin/collect/openrouter", () => {
    it("rejects request without credentials (401)", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({ auth: undefined });
      const res = await POST(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it("rejects request with invalid credentials (401)", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({ auth: "Basic d3Jvbmc6d3Jvbmc=" }); // wrong:wrong
      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it("rejects request with valid credentials but missing Origin/Referer (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({ auth: validAuthHeader }); // no origin/referer
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("rejects request with cross-origin Origin header (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({
        auth: validAuthHeader,
        origin: "https://evil.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("accepts request with valid credentials and same-origin Origin header", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({
        auth: validAuthHeader,
        origin: "https://example.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ok).toBe(true);
    });

    it("accepts request with valid credentials and same-origin Referer header", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({
        auth: validAuthHeader,
        referer: "https://example.com/admin",
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ok).toBe(true);
    });

    it("rejects request whose Referer is on a string-prefix attacker domain (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({
        auth: validAuthHeader,
        referer: "https://example.com.evil.com/x",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("GET request rejects request without credentials (401)", async () => {
      const { GET } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({ method: "GET" });
      const res = await GET(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it("GET request works with valid credentials", async () => {
      const { GET } = await import("@/app/api/admin/collect/openrouter/route");
      const req = createRequest({ method: "GET", auth: validAuthHeader });
      const res = await GET(req);
      expect(res.status).toBe(200);
    });
  });

  describe("POST /api/admin/collect/gemini", () => {
    it("rejects request without credentials (401)", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({ auth: undefined });
      const res = await POST(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it("rejects request with invalid credentials (401)", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({ auth: "Basic d3Jvbmc6d3Jvbmc=" });
      const res = await POST(req);
      expect(res.status).toBe(401);
    });

    it("rejects request with valid credentials but missing Origin/Referer (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({ auth: validAuthHeader });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("rejects request with cross-origin Origin header (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({
        auth: validAuthHeader,
        origin: "https://evil.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("accepts request with valid credentials and same-origin Origin header", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({
        auth: validAuthHeader,
        origin: "https://example.com",
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ok).toBe(true);
    });

    it("accepts request with valid credentials and same-origin Referer header", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({
        auth: validAuthHeader,
        referer: "https://example.com/admin",
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.ok).toBe(true);
    });

    it("rejects request whose Referer is on a string-prefix attacker domain (CSRF 403)", async () => {
      const { POST } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({
        auth: validAuthHeader,
        referer: "https://example.com.evil.com/x",
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain("CSRF");
    });

    it("GET request rejects request without credentials (401)", async () => {
      const { GET } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({ method: "GET" });
      const res = await GET(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it("GET request works with valid credentials", async () => {
      const { GET } = await import("@/app/api/admin/collect/gemini/route");
      const req = createRequest({ method: "GET", auth: validAuthHeader });
      const res = await GET(req);
      expect(res.status).toBe(200);
    });
  });

  describe("GET /api/verification-queue", () => {
    function queueRequest(overrides: { auth?: string } = {}): NextRequest {
      const url = "https://example.com/api/verification-queue";
      const headers = new Headers();
      headers.set("host", "example.com");
      if (overrides.auth) headers.set("authorization", overrides.auth);
      return new NextRequest(url, { method: "GET", headers });
    }

    it("rejects unauthenticated request with 401", async () => {
      const { GET } = await import("@/app/api/verification-queue/route");
      const res = await GET(queueRequest());
      expect(res.status).toBe(401);
      expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it("rejects request with invalid credentials with 401", async () => {
      const { GET } = await import("@/app/api/verification-queue/route");
      const res = await GET(queueRequest({ auth: "Basic d3Jvbmc6d3Jvbmc=" }));
      expect(res.status).toBe(401);
    });

    it("accepts request with valid Basic Auth (200)", async () => {
      const { GET } = await import("@/app/api/verification-queue/route");
      const res = await GET(queueRequest({ auth: validAuthHeader }));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toHaveProperty("count");
      expect(json).toHaveProperty("queue");
      expect(json).toHaveProperty("contradictions");
      expect(json).toHaveProperty("dataIssues");
    });
  });
});

describe("Middleware Security Boundaries", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    setupTestAuth();
  });

  afterEach(() => {
    vi.resetModules();
    process.env = originalEnv;
  });

  function createMiddlewareRequest(path: string, authHeader?: string) {
    const url = `https://example.com${path}`;
    const headers = new Headers();
    headers.set("host", "example.com");
    if (authHeader) headers.set("authorization", authHeader);
    return new NextRequest(url, { method: "GET", headers });
  }

  it("/admin without credentials returns an admin challenge", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("/admin/ without credentials returns an admin challenge", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin/");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("/admin/verify without credentials returns an admin challenge", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin/verify");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("/admin/nested/path without credentials returns an admin challenge", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin/some/nested/path");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("/admin with valid credentials allows request", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin", validAuthHeader);
    const res = await middleware(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-verified-by")).toBe("admin");
  });

  it("/admin/ with valid credentials allows request", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin/", validAuthHeader);
    const res = await middleware(req);
    expect(res.status).toBe(200);
  });

  it("/admin with invalid credentials returns an admin challenge", async () => {
    const { middleware } = await import("@/middleware");
    const req = createMiddlewareRequest("/admin", "Basic d3Jvbmc6d3Jvbmc=");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Basic realm="FreeAI.today Admin"');
  });

  it("middleware matcher keeps admin auth, API limits, and request IDs site-wide", async () => {
    // Request correlation and public API limits apply to all routes; admin
    // pages and APIs retain their existing Basic Auth protections.
    const { config } = await import("@/middleware");
    expect(config.matcher).toEqual(["/:path*"]);
  });
});
