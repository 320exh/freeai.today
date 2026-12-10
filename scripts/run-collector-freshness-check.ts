import { readFileSync } from "node:fs";
import path from "node:path";
import {
  checkFreshnessDatabase,
  CHECKED_COLLECTORS,
  type FreshnessReport,
  type ProviderFreshness,
} from "./check-collector-freshness";

const EXPECTED_IDS = CHECKED_COLLECTORS.map(({ id }) => id);
const PING_KEYS = [...EXPECTED_IDS, "heartbeat"] as const;
const DEFAULT_DATABASE = "/opt/freeai/data/freeai.db";
const MAX_EVENT_BODY_LENGTH = 4_000;

export type PingKey = (typeof PING_KEYS)[number];
export type PingTargets = Record<PingKey, URL>;
export type PingFetch = typeof fetch;

export interface SignalResult {
  key: PingKey;
  delivered: boolean;
  status: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function providerStateMatchesIssues(provider: ProviderFreshness): boolean {
  const hasFailure = provider.issues.some((item) => item.severity === "failure");
  const expected = hasFailure ? "failure" : provider.issues.length ? "warning" : "healthy";
  return provider.state === expected;
}

/** Reject incomplete/error reports, but accept valid reports with provider findings. */
export function isValidFreshnessReport(value: unknown): value is FreshnessReport {
  if (!isRecord(value)) return false;
  if (
    typeof value.checkedAt !== "string" ||
    !Number.isFinite(Date.parse(value.checkedAt)) ||
    (value.exitCode !== 0 && value.exitCode !== 1) ||
    value.ok !== (value.exitCode === 0) ||
    !Array.isArray(value.providers) ||
    value.providers.length !== EXPECTED_IDS.length
  ) {
    return false;
  }

  const providers = value.providers as unknown[];
  if (providers.some((provider) => !isRecord(provider))) return false;
  const ids = providers.map((provider) => (provider as Record<string, unknown>).id);
  if (
    ids.some((id) => typeof id !== "string") ||
    new Set(ids).size !== EXPECTED_IDS.length ||
    EXPECTED_IDS.some((id) => !ids.includes(id))
  ) {
    return false;
  }

  let hasIssues = false;
  for (const candidate of providers) {
    const provider = candidate as Record<string, unknown>;
    if (
      typeof provider.name !== "string" ||
      !["healthy", "warning", "failure"].includes(String(provider.state)) ||
      !Array.isArray(provider.issues)
    ) {
      return false;
    }
    for (const item of provider.issues) {
      if (
        !isRecord(item) ||
        typeof item.code !== "string" ||
        typeof item.message !== "string" ||
        !["warning", "failure"].includes(String(item.severity))
      ) {
        return false;
      }
    }
    hasIssues ||= provider.issues.length > 0;
    if (!providerStateMatchesIssues(provider as unknown as ProviderFreshness)) return false;
  }

  return value.exitCode === (hasIssues ? 1 : 0);
}

/** Parse root-provisioned check-in URLs without ever including a value in errors. */
export function parsePingTargets(serialized: string): PingTargets {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error("Healthchecks credential is not valid JSON.");
  }
  if (!isRecord(parsed) || Object.keys(parsed).length !== PING_KEYS.length) {
    throw new Error("Healthchecks credential has an unexpected shape.");
  }

  const result = {} as PingTargets;
  const seen = new Set<string>();
  for (const key of PING_KEYS) {
    const value = parsed[key];
    if (typeof value !== "string") {
      throw new Error("Healthchecks credential is missing a required target.");
    }
    let target: URL;
    try {
      target = new URL(value);
    } catch {
      throw new Error("Healthchecks credential contains an invalid target.");
    }
    if (
      target.protocol !== "https:" ||
      target.hostname !== "hc-ping.com" ||
      target.port ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      !/^\/[0-9a-f-]{36}$/i.test(target.pathname) ||
      seen.has(target.pathname)
    ) {
      throw new Error("Healthchecks credential contains an unapproved target.");
    }
    seen.add(target.pathname);
    result[key] = target;
  }
  return result;
}

function safeEventText(value: string): string {
  return value
    .replace(/https?:\/\/\S+/gi, "[link omitted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
}

function providerEventBody(provider: ProviderFreshness): string {
  const lines = [
    `${provider.state.toUpperCase()}: ${safeEventText(provider.name)}`,
    ...provider.issues.map((item) =>
      `${item.severity.toUpperCase()} [${safeEventText(item.code)}]: ${safeEventText(item.message)}`,
    ),
  ];
  return lines.join("\n").slice(0, MAX_EVENT_BODY_LENGTH);
}

async function sendPing(
  key: PingKey,
  target: URL,
  failed: boolean,
  body: string | undefined,
  fetcher: PingFetch,
): Promise<SignalResult> {
  const url = new URL(target);
  if (failed) url.pathname += "/fail";
  try {
    const response = await fetcher(url, {
      method: "POST",
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
    const responseBody = await response.text();
    const delivered = response.status === 200 && responseBody.trim() === "OK";
    return { key, delivered, status: response.status };
  } catch {
    // Do not log an exception: request errors can contain the secret ping URL.
    return { key, delivered: false, status: null };
  }
}

/** The checker heartbeat is sent first for every valid report, independent of provider state. */
export async function dispatchFreshnessSignals(
  report: FreshnessReport,
  targets: PingTargets,
  fetcher: PingFetch = fetch,
): Promise<SignalResult[]> {
  const heartbeatBody =
    `Valid read-only freshness report at ${report.checkedAt}; provider results are signaled separately.`;
  const results = [
    await sendPing("heartbeat", targets.heartbeat, false, heartbeatBody, fetcher),
  ];

  for (const provider of report.providers) {
    const key = provider.id as Exclude<PingKey, "heartbeat">;
    const failed = provider.state !== "healthy";
    const body = failed ? providerEventBody(provider) : undefined;
    results.push(await sendPing(key, targets[key], failed, body, fetcher));
  }
  return results;
}

function readCredentialTargets(): PingTargets {
  const credentialsDirectory = process.env.CREDENTIALS_DIRECTORY;
  if (!credentialsDirectory) {
    throw new Error("systemd credentials are unavailable.");
  }
  return parsePingTargets(
    readFileSync(path.join(credentialsDirectory, "healthchecks"), "utf8"),
  );
}

async function main(): Promise<void> {
  try {
    const report = checkFreshnessDatabase(process.env.FREEAI_DB_PATH ?? DEFAULT_DATABASE);
    if (!isValidFreshnessReport(report)) {
      console.error("Checker did not produce a valid report; no signals sent.");
      process.exitCode = 2;
      return;
    }

    const results = await dispatchFreshnessSignals(report, readCredentialTargets());
    const delivered = results.filter((result) => result.delivered).length;
    const failures = results.filter((result) => !result.delivered);
    const warnings = report.providers.filter((provider) => provider.state === "warning").length;
    const providerFailures = report.providers.filter((provider) => provider.state === "failure").length;
    console.log(
      `Valid report; providers healthy=${EXPECTED_IDS.length - warnings - providerFailures} ` +
      `warning=${warnings} failure=${providerFailures}; Healthchecks signals delivered=${delivered}/${results.length}.`,
    );
    for (const result of failures) {
      console.error(`Healthchecks route failed for ${result.key}; response=${result.status ?? "network_error"}.`);
    }
    if (failures.length) process.exitCode = 1;
  } catch (error) {
    // Error messages from HTTP libraries and filesystem paths can expose credentials.
    const category = error instanceof Error ? error.name : "UnknownError";
    console.error(`Freshness check aborted (${category}); no further details logged.`);
    process.exitCode = 2;
  }
}

if (process.argv[1]?.endsWith("run-collector-freshness-check.ts")) {
  void main();
}
