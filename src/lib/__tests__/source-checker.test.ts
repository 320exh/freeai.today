import { afterEach, describe, expect, it } from "vitest";
import { DbSourceCheckSink } from "@/lib/collectors/sourceCheckSink";
import { getDb } from "@/lib/db";
import { detectContradictions } from "@/lib/queries";
import {
  isPublicSourceAddress,
  displaySourceUrl,
  parseCheckableSourceUrl,
  requestPublicSource,
  runSourceChecks,
  type SourceCheckMethod,
  type SourceCheckResult,
  type SourceCheckTarget,
  type SourceHttpRequest,
  type SourceHttpResponse,
} from "@/lib/source-checker";

const SOURCE_ID_PREFIX = "source-check-test-";
const CHECKED_AT = "2026-12-03T12:00:00.000Z";

function insertSource(id: string, url = "https://example.com/docs"): SourceCheckTarget {
  getDb().prepare("INSERT INTO sources (id, url, title) VALUES (?, ?, ?)").run(
    id,
    url,
    "Source checker test",
  );
  return { id, url, title: "Source checker test" };
}

function scriptedRequest(responses: Array<SourceHttpResponse | Error>) {
  const calls: Array<{ url: string; method: SourceCheckMethod }> = [];
  const request: SourceHttpRequest = async (url, method) => {
    calls.push({ url, method });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error("No scripted response");
    return next;
  };
  return { calls, request };
}

function brokenSourceIssues() {
  return detectContradictions().filter((issue) => issue.code === "broken_source");
}

describe("source-link checker", () => {
  afterEach(() => {
    getDb().prepare("DELETE FROM sources WHERE id LIKE ?").run(`${SOURCE_ID_PREFIX}%`);
  });

  it("uses HEAD, follows safe redirects, and falls back to a ranged GET", async () => {
    const source = { id: `${SOURCE_ID_PREFIX}fallback`, url: "https://example.com/start" };
    const scripted = scriptedRequest([
      { status: 302, location: "/docs" },
      { status: 405 },
      { status: 200 },
    ]);
    const written: SourceCheckResult[] = [];

    const [result] = await runSourceChecks({
      sources: [source],
      sink: { recordCheck: (record) => written.push(record) },
      request: scripted.request,
      delayMs: 0,
      now: () => new Date(CHECKED_AT),
    });

    expect(scripted.calls).toEqual([
      { url: "https://example.com/start", method: "HEAD" },
      { url: "https://example.com/docs", method: "HEAD" },
      { url: "https://example.com/docs", method: "GET" },
    ]);
    expect(result).toMatchObject({ status: "reachable", httpStatus: 200, checkedAt: CHECKED_AT });
    expect(written).toEqual([result]);
  });

  it("waits between every request and omits query strings from display URLs", async () => {
    const waits: number[] = [];
    const sources = [
      { id: `${SOURCE_ID_PREFIX}rate-a`, url: "https://example.com/a" },
      { id: `${SOURCE_ID_PREFIX}rate-b`, url: "https://example.com/b" },
    ];

    await runSourceChecks({
      sources,
      sink: { recordCheck: () => undefined },
      request: scriptedRequest([{ status: 204 }, { status: 204 }]).request,
      delayMs: 1_000,
      sleep: async (ms) => { waits.push(ms); },
    });

    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(0);
    expect(displaySourceUrl("https://user:pass@example.com/a?token=secret#fragment"))
      .toBe("https://example.com/[path omitted]");
  });

  it("passes the configured request timeout to the transport", async () => {
    const timeouts: number[] = [];
    const request: SourceHttpRequest = async (_url, _method, timeoutMs) => {
      timeouts.push(timeoutMs);
      return { status: 200 };
    };

    await runSourceChecks({
      sources: [{ id: `${SOURCE_ID_PREFIX}timeout`, url: "https://example.com/" }],
      sink: { recordCheck: () => undefined },
      request,
      timeoutMs: 1_234,
      delayMs: 0,
    });

    expect(timeouts).toEqual([1_234]);
  });

  it("adds a broken_source issue only after two consecutive definitive failures", async () => {
    const source = insertSource(`${SOURCE_ID_PREFIX}twice`);
    const sink = new DbSourceCheckSink();

    await runSourceChecks({
      sources: [source],
      sink,
      request: scriptedRequest([{ status: 404 }]).request,
      delayMs: 0,
      now: () => new Date(CHECKED_AT),
    });
    expect(brokenSourceIssues()).toEqual([]);

    await runSourceChecks({
      sources: [source],
      sink,
      request: scriptedRequest([{ status: 410 }]).request,
      delayMs: 0,
      now: () => new Date(CHECKED_AT),
    });
    expect(brokenSourceIssues()).toEqual([
      expect.objectContaining({
        severity: "warning",
        entityType: "source",
        entityId: source.id,
        code: "broken_source",
        message: expect.stringContaining("2 consecutive"),
      }),
    ]);
    expect(getDb().prepare(
      "SELECT last_check_status, consecutive_failures, last_checked_at FROM sources WHERE id = ?",
    ).get(source.id)).toEqual({
      last_check_status: "broken",
      consecutive_failures: 2,
      last_checked_at: CHECKED_AT,
    });
  });

  it("treats 403 and 429 as unknown and resets a broken streak", async () => {
    const source = insertSource(`${SOURCE_ID_PREFIX}unknown`);
    const sink = new DbSourceCheckSink();
    const run = (status: number) => runSourceChecks({
      sources: [source],
      sink,
      request: scriptedRequest([{ status }]).request,
      delayMs: 0,
      now: () => new Date(CHECKED_AT),
    });

    await run(404);
    await run(410);
    expect(brokenSourceIssues().some((issue) => issue.entityId === source.id)).toBe(true);

    for (const status of [403, 429]) {
      const [result] = await run(status);
      expect(result.status).toBe("unknown");
      expect(brokenSourceIssues().some((issue) => issue.entityId === source.id)).toBe(false);
    }

    await run(410);
    expect(getDb().prepare(
      "SELECT last_check_status, consecutive_failures FROM sources WHERE id = ?",
    ).get(source.id)).toEqual({ last_check_status: "broken", consecutive_failures: 1 });
    expect(brokenSourceIssues().some((issue) => issue.entityId === source.id)).toBe(false);
  });

  it("classifies definitive DNS failures as broken and transient DNS errors as unknown", async () => {
    const source = { id: `${SOURCE_ID_PREFIX}dns`, url: "https://example.com/docs" };
    const missing = Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    const temporary = Object.assign(new Error("temporary lookup failure"), { code: "EAI_AGAIN" });

    const [broken] = await runSourceChecks({
      sources: [source],
      sink: { recordCheck: () => undefined },
      request: scriptedRequest([missing]).request,
      delayMs: 0,
    });
    const [unknown] = await runSourceChecks({
      sources: [source],
      sink: { recordCheck: () => undefined },
      request: scriptedRequest([temporary]).request,
      delayMs: 0,
    });

    expect(broken.status).toBe("broken");
    expect(unknown.status).toBe("unknown");
  });

  it("dry runs make checks but never write source health fields", async () => {
    const source = insertSource(`${SOURCE_ID_PREFIX}dry`);

    const [result] = await runSourceChecks({
      sources: [source],
      sink: new DbSourceCheckSink(),
      dryRun: true,
      request: scriptedRequest([{ status: 404 }]).request,
      delayMs: 0,
    });

    expect(result.status).toBe("broken");
    expect(getDb().prepare(
      "SELECT last_checked_at, last_check_status, consecutive_failures FROM sources WHERE id = ?",
    ).get(source.id)).toEqual({
      last_checked_at: null,
      last_check_status: null,
      consecutive_failures: 0,
    });
  });

  it("rejects unsafe destinations and redirects before making a request", async () => {
    expect(() => parseCheckableSourceUrl("file:///etc/passwd")).toThrow();
    expect(() => parseCheckableSourceUrl("https://user:password@example.com/")).toThrow();
    expect(() => parseCheckableSourceUrl("http://127.0.0.1/")).toThrow();
    expect(() => parseCheckableSourceUrl("http://metadata.internal/")).toThrow();

    await expect(requestPublicSource("https://example.com/", "HEAD", {
      resolveHost: async () => [{ address: "10.0.0.5", family: 4 }],
    })).rejects.toThrow();

    const scripted = scriptedRequest([{ status: 302, location: "http://localhost/admin" }]);
    const [result] = await runSourceChecks({
      sources: [{ id: `${SOURCE_ID_PREFIX}redirect`, url: "https://example.com/" }],
      sink: { recordCheck: () => undefined },
      request: scripted.request,
      delayMs: 0,
    });
    expect(result.status).toBe("unknown");
    expect(scripted.calls).toHaveLength(1);
  });

  it("allows public addresses but blocks private, reserved, and documentation ranges", () => {
    for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]) {
      expect(isPublicSourceAddress(address)).toBe(true);
    }
    for (const address of [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.0.1",
      "198.51.100.2",
      "203.0.113.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "2001:db8::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPublicSourceAddress(address)).toBe(false);
    }
  });
});
