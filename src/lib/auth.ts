import { scrypt, timingSafeEqual, randomBytes } from "node:crypto";
import { promisify } from "node:util";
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
  };
  if (!suppressChallenge) {
    headers["WWW-Authenticate"] = `Basic realm="${realm}"`;
  }
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers,
  });
}
