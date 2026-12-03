import { createHash } from "node:crypto";

export const PUBLIC_API_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";

function weakTag(value: string): string {
  return value.trim().replace(/^W\//i, "");
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const expected = weakTag(etag);
  return header.split(",").some((candidate) => {
    const tag = candidate.trim();
    return tag === "*" || weakTag(tag) === expected;
  });
}

/**
 * Add app-level cache validators to successful responses from the approved
 * public GET APIs. Errors and other methods keep their existing cache policy.
 */
export async function withPublicApiCache(
  request: Request,
  response: Response,
): Promise<Response> {
  if (request.method !== "GET" || response.status !== 200) return response;

  const body = await response.clone().text();
  const etag = `W/"${createHash("sha256").update(body).digest("base64url")}"`;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", PUBLIC_API_CACHE_CONTROL);
  headers.set("ETag", etag);

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    headers.delete("Content-Length");
    headers.delete("Content-Type");
    return new Response(null, {
      status: 304,
      headers,
    });
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
