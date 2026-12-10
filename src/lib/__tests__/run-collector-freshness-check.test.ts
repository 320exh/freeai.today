import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  dispatchFreshnessSignals,
  isValidFreshnessReport,
  parsePingTargets,
} from "../../../scripts/run-collector-freshness-check";
import {
  CHECKED_COLLECTORS,
  type FreshnessReport,
} from "../../../scripts/check-collector-freshness";

function targetFor(id: string): string {
  return ["https:", "", "hc-ping.com", id].join("/");
}

const TARGETS = {
  google: targetFor(randomUUID()),
  openrouter: targetFor(randomUUID()),
  groq: targetFor(randomUUID()),
  sambanova: targetFor(randomUUID()),
  heartbeat: targetFor(randomUUID()),
};

function reportWithFindings(): FreshnessReport {
  return {
    ok: false,
    checkedAt: "2026-12-10T06:00:00.000Z",
    thresholds: { overdueRunMinutes: 90, evidenceExpiryWarningHours: 2 },
    providers: CHECKED_COLLECTORS.map(({ id, name }) => {
      if (id === "google") {
        return {
          id, name, state: "warning" as const, runAssessment: "healthy" as const,
          latestRun: null,
          evidence: {
            routesChecked: 0, inactiveRoutesIncluded: 0, requiredClaims: 0,
            evaluatedRequiredClaims: 0, ambiguousRequiredClaims: 0,
            checkedClaims: 0, expired: 0, expiringWithinTwoHours: 0,
            missingExpiry: 0, explicitUnknowns: 0,
            samples: { expired: [], expiringWithinTwoHours: [], missingExpiry: [], explicitUnknowns: [] },
          },
          issues: [{ code: "evidence_expiring", severity: "warning" as const, message: "Evidence expires soon." }],
          limitations: [],
        };
      }
      if (id === "openrouter") {
        return {
          id, name, state: "failure" as const, runAssessment: "failed" as const,
          latestRun: null,
          evidence: {
            routesChecked: 0, inactiveRoutesIncluded: 0, requiredClaims: 0,
            evaluatedRequiredClaims: 0, ambiguousRequiredClaims: 0,
            checkedClaims: 0, expired: 0, expiringWithinTwoHours: 0,
            missingExpiry: 0, explicitUnknowns: 0,
            samples: { expired: [], expiringWithinTwoHours: [], missingExpiry: [], explicitUnknowns: [] },
          },
          issues: [{ code: "run_failed", severity: "failure" as const, message: "Latest run failed." }],
          limitations: [],
        };
      }
      return {
        id, name, state: "healthy" as const, runAssessment: "healthy" as const,
        latestRun: null,
        evidence: {
          routesChecked: 0, inactiveRoutesIncluded: 0, requiredClaims: 0,
          evaluatedRequiredClaims: 0, ambiguousRequiredClaims: 0,
          checkedClaims: 1, expired: 0, expiringWithinTwoHours: 0,
          missingExpiry: 0, explicitUnknowns: id === "groq" ? 2 : 0,
          samples: { expired: [], expiringWithinTwoHours: [], missingExpiry: [], explicitUnknowns: [] },
        },
        issues: [],
        limitations: [],
      };
    }),
    limitations: [],
    exitCode: 1,
  };
}

describe("permanent freshness signal routing", () => {
  it("accepts five unique Healthchecks targets and rejects foreign or duplicate targets", () => {
    const parsed = parsePingTargets(JSON.stringify(TARGETS));
    expect(Object.keys(parsed).sort()).toEqual([
      "google", "groq", "heartbeat", "openrouter", "sambanova",
    ]);

    const foreignTarget = new URL(TARGETS.google);
    foreignTarget.hostname = "example.invalid";
    expect(() => parsePingTargets(JSON.stringify({
      ...TARGETS,
      google: foreignTarget.toString(),
    }))).toThrow("unapproved target");

    expect(() => parsePingTargets(JSON.stringify({
      ...TARGETS,
      heartbeat: TARGETS.google,
    }))).toThrow("unapproved target");
  });

  it("validates a report with provider findings without suppressing its heartbeat", async () => {
    const report = reportWithFindings();
    expect(isValidFreshnessReport(report)).toBe(true);
    const targets = parsePingTargets(JSON.stringify(TARGETS));
    const keyByPath = new Map(
      Object.entries(TARGETS).map(([key, value]) => [new URL(value).pathname, key]),
    );
    const calls: Array<{
      key: string;
      method: string;
      failureRoute: boolean;
      bodyPresent: boolean;
      hasHeartbeatText: boolean;
      hasWarningText: boolean;
      hasFailureText: boolean;
    }> = [];
    const fetcher = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const received = new URL(String(input));
      const failureRoute = received.pathname.endsWith("/fail");
      const basePath = failureRoute ? received.pathname.slice(0, -5) : received.pathname;
      const body = init?.body == null ? "" : String(init.body);
      calls.push({
        key: keyByPath.get(basePath) ?? "unmatched",
        method: init?.method ?? "",
        failureRoute,
        bodyPresent: body.length > 0,
        hasHeartbeatText: body.includes("Valid read-only freshness report"),
        hasWarningText: body.includes("WARNING"),
        hasFailureText: body.includes("FAILURE"),
      });
      return new Response("OK", { status: 200 });
    });

    const results = await dispatchFreshnessSignals(report, targets, fetcher as typeof fetch);

    expect(results.every((result) => result.delivered)).toBe(true);
    expect(calls).toHaveLength(5);
    expect(calls.map(({ key }) => key)).toEqual([
      "heartbeat",
      ...CHECKED_COLLECTORS.map(({ id }) => id),
    ]);
    expect(calls.every(({ method }) => method === "POST")).toBe(true);

    const byKey = new Map(calls.map((call) => [call.key, call]));
    expect(byKey.get("heartbeat")?.hasHeartbeatText).toBe(true);
    expect(byKey.get("heartbeat")?.failureRoute).toBe(false);
    expect(byKey.get("google")?.failureRoute).toBe(true);
    expect(byKey.get("google")?.hasWarningText).toBe(true);
    expect(byKey.get("openrouter")?.failureRoute).toBe(true);
    expect(byKey.get("openrouter")?.hasFailureText).toBe(true);
    expect(byKey.get("groq")?.bodyPresent).toBe(false);
    expect(byKey.get("sambanova")?.bodyPresent).toBe(false);
  });

  it("rejects checker-error reports before they can trigger any signal", () => {
    expect(isValidFreshnessReport({
      ok: false, checkedAt: new Date().toISOString(), exitCode: 2, providers: [],
    })).toBe(false);
  });
});
