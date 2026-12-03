import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export const SOURCE_CHECK_DELAY_MS = 1_000;
export const SOURCE_CHECK_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type SourceCheckStatus = "reachable" | "broken" | "unknown";
export type SourceCheckMethod = "HEAD" | "GET";

export interface SourceCheckTarget {
  id: string;
  url: string;
  title?: string | null;
}

export interface SourceCheckResult extends SourceCheckTarget {
  checkedAt: string;
  status: SourceCheckStatus;
  httpStatus: number | null;
}

export interface SourceCheckSink {
  recordCheck(result: SourceCheckResult): void;
}

export interface SourceHttpResponse {
  status: number;
  location?: string | null;
}

export type SourceHttpRequest = (
  url: string,
  method: SourceCheckMethod,
  timeoutMs: number,
) => Promise<SourceHttpResponse>;

export interface ResolvedSourceAddress {
  address: string;
  family: number;
}

export class UnsafeSourceUrlError extends Error {
  constructor(message = "Source URL is not allowed") {
    super(message);
    this.name = "UnsafeSourceUrlError";
  }
}

function isPrivateOrReservedIpv4(address: string): boolean {
  const [a, b, c] = address.split(".").map(Number);

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function ipv6ToGroups(address: string): number[] | null {
  const normalized = address.toLowerCase();
  if (normalized.includes("%")) return null;

  let expandedAddress = normalized;
  if (expandedAddress.includes(".")) {
    const lastColon = expandedAddress.lastIndexOf(":");
    const ipv4Tail = expandedAddress.slice(lastColon + 1);
    if (isIP(ipv4Tail) !== 4) return null;
    const octets = ipv4Tail.split(".").map(Number);
    const firstGroup = ((octets[0] << 8) | octets[1]).toString(16);
    const secondGroup = ((octets[2] << 8) | octets[3]).toString(16);
    expandedAddress = `${expandedAddress.slice(0, lastColon)}:${firstGroup}:${secondGroup}`;
  }

  const halves = expandedAddress.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missingGroups = 8 - left.length - right.length;
  if ((halves.length === 1 && missingGroups !== 0) || (halves.length === 2 && missingGroups < 1)) {
    return null;
  }
  const groups = [...left, ...Array(missingGroups).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) {
    return null;
  }

  return groups.map((group) => Number.parseInt(group, 16));
}

export function isPublicSourceAddress(address: string): boolean {
  const unwrapped = address.replace(/^\[|\]$/g, "");
  const family = isIP(unwrapped);
  if (family === 4) return !isPrivateOrReservedIpv4(unwrapped);
  if (family !== 6) return false;

  const groups = ipv6ToGroups(unwrapped);
  if (groups === null) return false;

  // IPv4-mapped IPv6 must satisfy the IPv4 policy too.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const mappedAddress = [
      groups[6] >>> 8,
      groups[6] & 255,
      groups[7] >>> 8,
      groups[7] & 255,
    ].join(".");
    return !isPrivateOrReservedIpv4(mappedAddress);
  }

  // Only accept global-unicast 2000::/3, excluding documentation and transition
  // ranges that can embed or tunnel to non-public IPv4 addresses.
  const isGlobalUnicast = groups[0] >= 0x2000 && groups[0] <= 0x3fff;
  const isDocumentation = groups[0] === 0x2001 && groups[1] === 0x0db8;
  const isTeredo = groups[0] === 0x2001 && groups[1] === 0;
  const isSixToFour = groups[0] === 0x2002;
  return isGlobalUnicast && !isDocumentation && !isTeredo && !isSixToFour;
}

export function parseCheckableSourceUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeSourceUrlError("Source URL is invalid");
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new UnsafeSourceUrlError("Only credential-free HTTP(S) URLs are allowed");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".test") ||
    hostname.endsWith(".invalid") ||
    (isIP(hostname) !== 0 && !isPublicSourceAddress(hostname))
  ) {
    throw new UnsafeSourceUrlError("Source URL must use a public hostname");
  }

  url.hash = "";
  return url;
}

async function resolvePublicAddress(hostname: string): Promise<ResolvedSourceAddress[]> {
  const family = isIP(hostname);
  if (family !== 0) {
    if (!isPublicSourceAddress(hostname)) {
      throw new UnsafeSourceUrlError("Source URL resolves to a non-public address");
    }
    return [{ address: hostname, family }];
  }

  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0) {
    throw Object.assign(new Error("DNS lookup returned no addresses"), { code: "ENOTFOUND" });
  }
  if (addresses.some(({ address }) => !isPublicSourceAddress(address))) {
    throw new UnsafeSourceUrlError("Source hostname resolves to a non-public address");
  }
  return addresses;
}

export async function requestPublicSource(
  input: string,
  method: SourceCheckMethod,
  options: {
    timeoutMs?: number;
    resolveHost?: (hostname: string) => Promise<ResolvedSourceAddress[]>;
  } = {},
): Promise<SourceHttpResponse> {
  const url = parseCheckableSourceUrl(input);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await (options.resolveHost ?? resolvePublicAddress)(hostname);
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicSourceAddress(address))) {
    throw new UnsafeSourceUrlError("Source hostname resolves to a non-public address");
  }

  const address = addresses[0];
  const timeoutMs = options.timeoutMs ?? SOURCE_CHECK_TIMEOUT_MS;
  const requestOptions = {
    hostname: address.address,
    port: url.port || undefined,
    method,
    path: `${url.pathname}${url.search}`,
    headers: {
      Host: url.host,
      "User-Agent": "FreeAI.today source checker",
      Accept: "*/*",
      ...(method === "GET" ? { Range: "bytes=0-0" } : {}),
    },
    maxHeaderSize: 16 * 1024,
  };

  return new Promise((resolve, reject) => {
    const req =
      url.protocol === "https:"
        ? httpsRequest({
            ...requestOptions,
            servername: isIP(hostname) === 0 ? hostname : undefined,
          })
        : httpRequest(requestOptions);

    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error("Source request timed out"), { code: "ETIMEDOUT" }));
    });
    req.once("error", reject);
    req.once("response", (response) => {
      const result = { status: response.statusCode ?? 0, location: response.headers.location };
      response.on("error", () => undefined);
      response.destroy();
      resolve(result);
    });
    req.end();
  });
}

function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current !== "object") return null;
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string") return record.code;
    current = record.cause;
  }
  return null;
}

function isDefinitiveDnsFailure(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOTFOUND" || code === "EAI_NONAME";
}

async function followRedirects(
  input: string,
  method: SourceCheckMethod,
  request: SourceHttpRequest,
  timeoutMs: number,
): Promise<{ status: number; url: string }> {
  let current = parseCheckableSourceUrl(input);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await request(current.toString(), method, timeoutMs);
    if (!REDIRECT_STATUSES.has(response.status) || !response.location) {
      return { status: response.status, url: current.toString() };
    }
    if (redirects === MAX_REDIRECTS) return { status: 0, url: current.toString() };

    const next = parseCheckableSourceUrl(new URL(response.location, current).toString());
    if (current.protocol === "https:" && next.protocol !== "https:") {
      return { status: 0, url: current.toString() };
    }
    current = next;
  }

  return { status: 0, url: current.toString() };
}

async function classifySourceUrl(
  input: string,
  request: SourceHttpRequest,
  timeoutMs: number,
): Promise<{ status: SourceCheckStatus; httpStatus: number | null }> {
  try {
    parseCheckableSourceUrl(input);
    let response = await followRedirects(input, "HEAD", request, timeoutMs);
    if (response.status === 405 || response.status === 501) {
      response = await followRedirects(response.url, "GET", request, timeoutMs);
    }

    if (response.status === 404 || response.status === 410) {
      return { status: "broken", httpStatus: response.status };
    }
    if (response.status >= 200 && response.status < 400) {
      return { status: "reachable", httpStatus: response.status };
    }
    return { status: "unknown", httpStatus: response.status || null };
  } catch (error) {
    return {
      status: isDefinitiveDnsFailure(error) ? "broken" : "unknown",
      httpStatus: null,
    };
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runSourceChecks(options: {
  sources: SourceCheckTarget[];
  sink: SourceCheckSink;
  dryRun?: boolean;
  delayMs?: number;
  timeoutMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  request?: SourceHttpRequest;
}): Promise<SourceCheckResult[]> {
  const delayMs = Math.max(0, options.delayMs ?? SOURCE_CHECK_DELAY_MS);
  const timeoutMs = options.timeoutMs ?? SOURCE_CHECK_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const request: SourceHttpRequest =
    options.request ??
    ((url, method, requestTimeout) =>
      requestPublicSource(url, method, { timeoutMs: requestTimeout }));
  let previousRequestAt: number | null = null;

  const rateLimitedRequest: SourceHttpRequest = async (url, method, requestTimeout) => {
    const currentTime = Date.now();
    if (previousRequestAt !== null) {
      await sleep(Math.max(0, previousRequestAt + delayMs - currentTime));
    }
    previousRequestAt = Date.now();
    return request(url, method, requestTimeout);
  };

  const results: SourceCheckResult[] = [];
  for (const source of options.sources) {
    const health = await classifySourceUrl(source.url, rateLimitedRequest, timeoutMs);
    const result: SourceCheckResult = {
      id: source.id,
      url: source.url,
      title: source.title ?? null,
      checkedAt: now().toISOString(),
      ...health,
    };
    results.push(result);
    if (!options.dryRun) options.sink.recordCheck(result);
  }
  return results;
}

export function displaySourceUrl(input: string): string {
  try {
    const url = new URL(input);
    return `${url.protocol}//${url.host}/[path omitted]`;
  } catch {
    return "[invalid URL]";
  }
}
