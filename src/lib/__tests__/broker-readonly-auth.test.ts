import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import crypto from "node:crypto";

const requestAuth = vi.hoisted(() => ({
  authorization: "",
}));

vi.mock("next/headers", () => ({
  headers: () => new Headers([["authorization", requestAuth.authorization]]),
}));

vi.mock("@/lib/collectors/run", () => ({
  runOpenRouterCollector: vi.fn(),
  runGeminiCollector: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  getLastCollectorRuns: vi.fn(() => []),
  getVerificationQueue: vi.fn(() => []),
  detectDataQualityIssues: vi.fn(() => []),
}));

import {
  verifyAdminReadOnlyAuth,
  verifyBasicAuth,
} from "@/lib/auth";
import {
  runGeminiCollector,
  runOpenRouterCollector,
} from "@/lib/collectors/run";
import {
  GET as getGeminiRuns,
  POST as runGemini,
} from "@/app/api/admin/collect/gemini/route";
import {
  GET as getOpenRouterRuns,
  POST as runOpenRouter,
} from "@/app/api/admin/collect/openrouter/route";
import { GET as getVerificationQueue } from "@/app/api/verification-queue/route";
import {
  adminRunCollector,
  markVerified,
} from "@/lib/actions";

const ISSUER = "https://broker-readonly.test/agent";
const AUDIENCE = "https://api.freeai.today";
const SUBJECT = "opencode";
const KEY_ID = "synthetic-readonly-key";
const originalEnv = { ...process.env };

let privateKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
  const keys = await generateKeyPair("RS256");
  privateKey = keys.privateKey;
  publicJwk = {
    ...(await exportJWK(keys.publicKey)),
    alg: "RS256",
    kid: KEY_ID,
    use: "sig",
    key_ops: ["verify"],
  };
});

beforeEach(() => {
  process.env = { ...originalEnv };
  process.env.ADMIN_USERNAME = "admin";
  const salt = "0123456789abcdef0123456789abcdef";
  const hash = crypto.scryptSync("test-password", salt, 64).toString("hex");
  process.env.ADMIN_PASSWORD_HASH = `${salt}:${hash}`;
  process.env.FREEAI_AGENT_AUTH_ENABLED = "false";
  process.env.FREEAI_AGENT_AUTH_MODE = "broker-rs256";
  requestAuth.authorization = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...originalEnv };
  requestAuth.authorization = "";
  vi.restoreAllMocks();
});

async function makeToken(options: {
  keyId?: string;
  signingKey?: CryptoKey;
  issuer?: string;
  audience?: string;
  subject?: string;
  scope?: string;
  expiresIn?: string;
  issuedAt?: number;
  jti?: string;
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
} = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1_000);
  return new SignJWT({
    scope: options.scope ?? "freeai:verification:read",
    jti: options.jti ?? "synthetic-readonly-jti",
    ...options.claims,
  })
    .setProtectedHeader({
      alg: "RS256",
      kid: options.keyId ?? KEY_ID,
      typ: "JWT",
      ...options.header,
    })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setSubject(options.subject ?? SUBJECT)
    .setIssuedAt(options.issuedAt ?? now)
    .setExpirationTime(options.expiresIn ?? "5m")
    .sign(options.signingKey ?? privateKey);
}

function enableBrokerAuth(revokedKeyIds: string[] = []): void {
  process.env.FREEAI_AGENT_AUTH_ENABLED = "true";
  process.env.FREEAI_AGENT_AUTH_MODE = "broker-rs256";
  process.env.FREEAI_AGENT_SIGNING_ISSUER = ISSUER;
  process.env.FREEAI_AGENT_SIGNING_AUDIENCE = AUDIENCE;
  process.env.FREEAI_AGENT_SIGNING_SUBJECT = SUBJECT;
  process.env.FREEAI_AGENT_SIGNING_PUBLIC_KEYS_JSON = JSON.stringify({
    [KEY_ID]: publicJwk,
  });
  process.env.FREEAI_AGENT_SIGNING_REVOKED_KIDS = revokedKeyIds.join(",");
}

function withAuth(
  url: string,
  authorization: string,
  init: { method?: string } = {},
) {
  return new NextRequest(url, {
    method: init.method,
    headers: {
      authorization,
      host: "freeai.today",
      origin: "https://freeai.today",
      referer: "https://freeai.today/admin",
    },
  });
}

describe("disabled broker verifier and read-only boundary", () => {
  it("keeps the verifier disabled by default while owner Basic Auth remains available", async () => {
    const token = await makeToken();
    const owner = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;
    delete process.env.FREEAI_AGENT_AUTH_ENABLED;
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();
    await expect(verifyBasicAuth(owner)).resolves.toBe("admin");

    process.env.FREEAI_AGENT_AUTH_ENABLED = "false";
    enableBrokerAuth();
    process.env.FREEAI_AGENT_AUTH_ENABLED = "false";
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();
    process.env.FREEAI_AGENT_AUTH_ENABLED = "TRUE";
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();
    await expect(verifyAdminReadOnlyAuth(owner)).resolves.toBe("admin");
  });

  it("fails closed for unsupported modes, missing trust settings, and private JWK material", async () => {
    enableBrokerAuth();
    const token = await makeToken();

    process.env.FREEAI_AGENT_AUTH_MODE = "auth0";
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();

    process.env.FREEAI_AGENT_AUTH_MODE = "broker-rs256";
    delete process.env.FREEAI_AGENT_SIGNING_AUDIENCE;
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();

    process.env.FREEAI_AGENT_SIGNING_AUDIENCE = AUDIENCE;
    process.env.FREEAI_AGENT_SIGNING_PUBLIC_KEYS_JSON = JSON.stringify({
      [KEY_ID]: { ...publicJwk, d: "not-public" },
    });
    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBeNull();
  });

  it("validates broker signature, configured claims, exact scope, and key revocation locally", async () => {
    enableBrokerAuth();
    const token = await makeToken();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(verifyAdminReadOnlyAuth(`Bearer ${token}`)).resolves.toBe(
      `agent:opencode:${SUBJECT}`,
    );
    await expect(verifyBasicAuth(`Bearer ${token}`)).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    const otherKeys = await generateKeyPair("RS256");
    for (const invalid of [
      await makeToken({ signingKey: otherKeys.privateKey }),
      await makeToken({ issuer: "https://attacker.test/agent" }),
      await makeToken({ audience: "https://other-api.test" }),
      await makeToken({ subject: "owner" }),
      await makeToken({ scope: "freeai:admin" }),
      await makeToken({ expiresIn: "6m" }),
      await makeToken({ expiresIn: "-1s" }),
      await makeToken({ issuedAt: Math.floor(Date.now() / 1_000) + 60 }),
      await makeToken({ jti: "" }),
      await makeToken({ claims: { email: "owner@example.invalid" } }),
      await makeToken({ header: { jku: "https://attacker.test/keys" } }),
      await makeToken({ keyId: "unknown-key" }),
    ]) {
      await expect(verifyAdminReadOnlyAuth(`Bearer ${invalid}`)).resolves.toBeNull();
    }

    const revokedToken = await makeToken();
    enableBrokerAuth([KEY_ID]);
    await expect(verifyAdminReadOnlyAuth(`Bearer ${revokedToken}`)).resolves.toBeNull();
    fetchSpy.mockRestore();
  });

  it("allows broker identities only on the three read-only route handlers", async () => {
    enableBrokerAuth();
    const token = await makeToken();
    const authorization = `Bearer ${token}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const queue = await getVerificationQueue(new Request(
      "https://freeai.today/api/verification-queue",
      { headers: { authorization } },
    ));
    const openRouterHistory = await getOpenRouterRuns(withAuth(
      "https://freeai.today/api/admin/collect/openrouter",
      authorization,
    ));
    const geminiHistory = await getGeminiRuns(withAuth(
      "https://freeai.today/api/admin/collect/gemini",
      authorization,
    ));
    expect(queue.status).toBe(200);
    expect(openRouterHistory.status).toBe(200);
    expect(geminiHistory.status).toBe(200);
    expect(openRouterHistory.headers.get("Cache-Control")).toBe("no-store");
    expect(geminiHistory.headers.get("Cache-Control")).toBe("no-store");
    expect(queue.headers.get("Cache-Control")).toBe("no-store");

    const denied = await Promise.all([
      runOpenRouter(withAuth(
        "https://freeai.today/api/admin/collect/openrouter",
        authorization,
        { method: "POST" },
      )),
      runOpenRouter(withAuth(
        "https://freeai.today/api/admin/collect/openrouter?dryRun=1",
        authorization,
        { method: "POST" },
      )),
      runGemini(withAuth(
        "https://freeai.today/api/admin/collect/gemini",
        authorization,
        { method: "POST" },
      )),
      runGemini(withAuth(
        "https://freeai.today/api/admin/collect/gemini?dryRun=1",
        authorization,
        { method: "POST" },
      )),
    ]);
    expect(denied.map((response) => response.status)).toEqual([401, 401, 401, 401]);
    expect(runOpenRouterCollector).not.toHaveBeenCalled();
    expect(runGeminiCollector).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps middleware and Server Actions Basic-only outside exact history/queue GETs", async () => {
    enableBrokerAuth();
    const token = await makeToken();
    const authorization = `Bearer ${token}`;
    const owner = `Basic ${Buffer.from("admin:test-password").toString("base64")}`;

    vi.resetModules();
    const { middleware } = await import("@/middleware");
    const invoke = (pathname: string, method = "GET", auth = authorization) =>
      middleware(new NextRequest(`https://freeai.today${pathname}`, {
        method,
        headers: { host: "freeai.today", authorization: auth },
      }));

    for (const path of [
      "/api/verification-queue",
      "/api/admin/collect/openrouter",
      "/api/admin/collect/gemini",
    ]) {
      expect((await invoke(path)).status, `broker GET ${path}`).toBe(200);
      expect((await invoke(path, "GET", owner)).status, `owner GET ${path}`).toBe(200);
    }

    for (const [path, method] of [
      ["/api/verification-queue", "POST"],
      ["/api/admin/collect/openrouter", "POST"],
      ["/api/admin/collect/gemini", "POST"],
      ["/api/admin/collect/openrouter/extra", "GET"],
      ["/admin", "GET"],
    ]) {
      expect((await invoke(path, method)).status, `broker ${method} ${path}`).toBe(401);
    }

    requestAuth.authorization = authorization;
    await expect(markVerified({ id: "not-readable-by-agent" })).rejects.toThrow("UNAUTHORIZED");
    await expect(adminRunCollector({
      collectorId: "openrouter",
      dryRun: false,
    })).rejects.toThrow("UNAUTHORIZED");
    expect(runOpenRouterCollector).not.toHaveBeenCalled();
    expect(runGeminiCollector).not.toHaveBeenCalled();
  });
});
