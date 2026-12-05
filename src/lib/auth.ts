import { scrypt, timingSafeEqual, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { extractBasicAuth } from "./basic-auth";

const scryptAsync = promisify(scrypt);

export { extractBasicAuth } from "./basic-auth";
export { verifyPreviewBasicAuth } from "./private-preview-mode";

export const ADMIN_USERNAME = process.env.ADMIN_USERNAME ?? "admin";

function getPasswordHash(): string {
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (!hash) {
    throw new Error("ADMIN_PASSWORD_HASH environment variable is not set");
  }
  return hash;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString("hex")}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [salt, derivedKey] = hash.split(":");
  if (!salt || !derivedKey) return false;
  const derivedKeyBuf = Buffer.from(derivedKey, "hex");
  const testKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return timingSafeEqual(testKey, derivedKeyBuf);
}

export async function verifyBasicAuth(authHeader: string | null): Promise<string | null> {
  const credentials = extractBasicAuth(authHeader);
  if (!credentials) return null;
  if (credentials.username !== ADMIN_USERNAME) return null;
  const hash = getPasswordHash();
  const valid = await verifyPassword(credentials.password, hash);
  return valid ? credentials.username : null;
}

const BROKER_AGENT_READ_PERMISSION = "freeai:verification:read";
const MAX_AGENT_ACCESS_TOKEN_LENGTH = 8_192;
const MAX_BROKER_AGENT_ACCESS_TOKEN_AGE_SECONDS = 5 * 60;
const AGENT_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const PRIVATE_JWK_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];

interface BrokerAgentAuthConfig {
  issuer: string;
  audience: string;
  subject: string;
  keys: Map<string, JWK>;
  revokedKeyIds: Set<string>;
}

function getBrokerAgentAuthConfig(): BrokerAgentAuthConfig | null {
  if (
    process.env.FREEAI_AGENT_AUTH_ENABLED !== "true" ||
    process.env.FREEAI_AGENT_AUTH_MODE !== "broker-rs256"
  ) {
    return null;
  }

  const issuer = process.env.FREEAI_AGENT_SIGNING_ISSUER;
  const audience = process.env.FREEAI_AGENT_SIGNING_AUDIENCE;
  const subject = process.env.FREEAI_AGENT_SIGNING_SUBJECT;
  const keysJson = process.env.FREEAI_AGENT_SIGNING_PUBLIC_KEYS_JSON;
  const revokedKeyIdsValue = process.env.FREEAI_AGENT_SIGNING_REVOKED_KIDS ?? "";

  if (
    !issuer ||
    !audience ||
    !subject ||
    !keysJson ||
    audience.length > 512 ||
    subject.length > 512 ||
    keysJson.length > 32_768 ||
    revokedKeyIdsValue.length > 2_048
  ) {
    return null;
  }

  try {
    const issuerUrl = new URL(issuer);
    if (
      issuerUrl.protocol !== "https:" ||
      issuerUrl.username ||
      issuerUrl.password ||
      issuerUrl.search ||
      issuerUrl.hash ||
      issuerUrl.href !== issuer
    ) {
      return null;
    }

    const parsedKeys: unknown = JSON.parse(keysJson);
    if (!parsedKeys || typeof parsedKeys !== "object" || Array.isArray(parsedKeys)) {
      return null;
    }

    const keyEntries = Object.entries(parsedKeys);
    if (keyEntries.length === 0 || keyEntries.length > 16) return null;

    const keys = new Map<string, JWK>();
    for (const [keyId, value] of keyEntries) {
      if (
        !AGENT_KEY_ID_PATTERN.test(keyId) ||
        !value ||
        typeof value !== "object" ||
        Array.isArray(value)
      ) {
        return null;
      }

      const jwk = value as Record<string, unknown>;
      if (
        jwk.kty !== "RSA" ||
        typeof jwk.n !== "string" ||
        typeof jwk.e !== "string" ||
        (jwk.kid !== undefined && jwk.kid !== keyId) ||
        (jwk.alg !== undefined && jwk.alg !== "RS256") ||
        (jwk.use !== undefined && jwk.use !== "sig") ||
        PRIVATE_JWK_MEMBERS.some((member) => member in jwk) ||
        (jwk.key_ops !== undefined &&
          (!Array.isArray(jwk.key_ops) ||
            jwk.key_ops.some((operation) => operation !== "verify")))
      ) {
        return null;
      }

      keys.set(keyId, {
        kty: "RSA",
        n: jwk.n,
        e: jwk.e,
        alg: "RS256",
        kid: keyId,
        use: "sig",
        key_ops: ["verify"],
      });
    }

    const revokedKeyIds = new Set<string>();
    for (const value of revokedKeyIdsValue.split(",")) {
      const keyId = value.trim();
      if (!keyId) continue;
      if (!AGENT_KEY_ID_PATTERN.test(keyId)) return null;
      revokedKeyIds.add(keyId);
    }

    return { issuer, audience, subject, keys, revokedKeyIds };
  } catch {
    return null;
  }
}

async function verifyBrokerAgentBearerAuth(authHeader: string): Promise<string | null> {
  const token = authHeader.slice("Bearer ".length);
  if (
    token.length > MAX_AGENT_ACCESS_TOKEN_LENGTH ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  ) {
    return null;
  }

  const config = getBrokerAgentAuthConfig();
  if (!config) return null;

  try {
    // The unverified kid selects only a locally configured key; tokens cannot
    // supply a key URL or trigger a remote JWKS lookup.
    const protectedHeader = decodeProtectedHeader(token);
    const keyId = protectedHeader.kid;
    if (
      protectedHeader.alg !== "RS256" ||
      protectedHeader.typ !== "JWT" ||
      Object.keys(protectedHeader).some(
        (member) => member !== "alg" && member !== "typ" && member !== "kid",
      ) ||
      typeof keyId !== "string" ||
      !AGENT_KEY_ID_PATTERN.test(keyId) ||
      config.revokedKeyIds.has(keyId)
    ) {
      return null;
    }

    const jwk = config.keys.get(keyId);
    if (!jwk) return null;

    const key = await importJWK(jwk, "RS256");
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["RS256"],
      issuer: config.issuer,
      audience: config.audience,
    });

    const now = Math.floor(Date.now() / 1_000);
    if (
      payload.sub !== config.subject ||
      payload.aud !== config.audience ||
      payload.scope !== BROKER_AGENT_READ_PERMISSION ||
      typeof payload.jti !== "string" ||
      payload.jti.length === 0 ||
      payload.jti.length > 128 ||
      Object.keys(payload).some(
        (claim) =>
          claim !== "iss" &&
          claim !== "aud" &&
          claim !== "sub" &&
          claim !== "scope" &&
          claim !== "iat" &&
          claim !== "exp" &&
          claim !== "jti",
      ) ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number" ||
      payload.iat > now + 30 ||
      payload.exp <= payload.iat ||
      payload.exp - payload.iat > MAX_BROKER_AGENT_ACCESS_TOKEN_AGE_SECONDS
    ) {
      return null;
    }

    return `agent:opencode:${payload.sub}`;
  } catch {
    // Do not expose token, key material, or JOSE error details.
    return null;
  }
}

/**
 * Read-only admin access. Owner Basic Auth remains unchanged; broker bearer
 * identities are accepted only on the exact GET routes that opt into this
 * verifier. Full-admin routes and Server Actions continue to require Basic Auth.
 */
export async function verifyAdminReadOnlyAuth(
  authHeader: string | null,
): Promise<string | null> {
  if (!authHeader) return null;
  if (authHeader.startsWith("Basic ")) return verifyBasicAuth(authHeader);
  if (authHeader.slice(0, "Bearer ".length).toLowerCase() !== "bearer ") return null;
  return verifyBrokerAgentBearerAuth(`Bearer ${authHeader.slice("Bearer ".length)}`);
}

export function requireAuthHeader(authHeader: string | null): string {
  if (!authHeader || !authHeader.startsWith("Basic ")) {
    throw new Error("UNAUTHORIZED");
  }
  return authHeader;
}

// `suppressChallenge` omits the WWW-Authenticate header for fetch-style
// requests (including Next.js router prefetches): a same-origin fetch that
// receives a Basic challenge makes the browser pop its native sign-in dialog
// on public pages. Real document navigations still get the challenge.
export function unauthorizedResponse(
  suppressChallenge = false,
  realm = "FreeAI.today Admin",
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
  if (!suppressChallenge) {
    headers["WWW-Authenticate"] = `Basic realm="${realm}"`;
  }
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers,
  });
}
